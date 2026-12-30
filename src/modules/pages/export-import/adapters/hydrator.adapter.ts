/**
 * modules/pages/export-import/adapters/hydrator.adapter.ts
 * Crisp 3-phase orchestrator hydrating extracted archive entries into Structure, Docstore,
 * Filestore, and Page aggregates using pure `HydrationPlanner` and `PageProvisioningRepository`.
 */
import { Injectable, Optional, Inject } from '@nestjs/common';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { PrismaService, isUuid, mapWithConcurrency } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  PageDomainEventBus,
  SagaRunner,
} from '@/modules/pages/core';
import { DocstoreService, type DocRanges } from '@/modules/pages/docstore';
import { FilestoreService } from '@/modules/pages/filestore';
import {
  StructureService,
  type PageNodeEntity,
} from '@/modules/pages/structure';
import { ArchiveEntryVo, ImportSummaryVo } from '../domain/archive.domain';
import {
  countPosixPathDepth,
  extractLatexTitle,
  HydrationPlanner,
  type PlannedHydrationTask,
  splitNormalizedDocLines,
} from '../domain/hydration-planner.domain';
import { PageProvisioningRepository } from '../repositories/page-provisioning.repository';
import type { HydrateProjectOptions } from '../types/archive.types';
import {
  hydrateFileEntry as hydrateFileEntryImpl,
  type FileHydrationSession,
} from './file-entry-hydrator';

const HYDRATE_CONCURRENCY = 6;

interface HydrationSession extends FileHydrationSession {
  isNewPage: boolean;
  preExtractedTitle: string | null;
  createdDirs: Set<string>;
  docContents: Map<string, string[]>;
  titledDocIds: Set<string>;
  totalDocs: number;
  totalFolders: number;
}

@Injectable()
export class PageArchiveHydratorAdapter {
  private readonly pageProvisioning: PageProvisioningRepository;

  constructor(
    private readonly structureService: StructureService,
    private readonly docstoreService: DocstoreService,
    private readonly filestoreService: FilestoreService,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    private readonly liveCollab?: LiveCollaborationPort,
    @Optional() private readonly domainEventBus?: PageDomainEventBus,
    @Optional()
    @Inject(PageProvisioningRepository)
    provisioningOrPrisma?: PageProvisioningRepository | PrismaService,
  ) {
    this.pageProvisioning =
      provisioningOrPrisma instanceof PageProvisioningRepository
        ? provisioningOrPrisma
        : new PageProvisioningRepository(provisioningOrPrisma);
  }

  public async hydrateProjectEntries(
    projectId: string,
    entries: ArchiveEntryVo[],
    userId?: string | null,
    preferredRootDocOrOptions?: string | HydrateProjectOptions,
    pageId?: string,
  ): Promise<ImportSummaryVo> {
    const options: HydrateProjectOptions =
      typeof preferredRootDocOrOptions === 'string'
        ? { preferredRootDoc: preferredRootDocOrOptions }
        : (preferredRootDocOrOptions ?? {});

    const canonicalSpaceId = this.pageProvisioning.resolveCanonicalSpaceId(
      projectId,
      userId,
    );
    const explicitPageId = pageId?.trim() || undefined;
    const shouldCreateNewPage =
      !explicitPageId &&
      Boolean(
        options.createNewPage || this.pageProvisioning.canProvisionPages(),
      );
    const effectivePageId =
      explicitPageId || (shouldCreateNewPage ? crypto.randomUUID() : undefined);
    const saga = new SagaRunner({ contextName: 'page-archive-hydration' });
    let compensationError: unknown;
    try {
      await this.liveCollab?.flushDocs(canonicalSpaceId, []);
      const plan = HydrationPlanner.plan(entries, {
        preferredRootDoc: options.preferredRootDoc,
        defaultTitle: options.defaultTitle,
      });
      if (shouldCreateNewPage && effectivePageId) {
        await saga.step(
          'page aggregate',
          () =>
            this.pageProvisioning.provisionNewPageAggregate({
              spaceId: canonicalSpaceId,
              pageId: effectivePageId,
              title: plan.initialTitle,
              userId,
            }),
          () => this.pageProvisioning.rollbackNewPageAggregate(effectivePageId),
        );
      }
      const session = await this.openHydrationSession(
        canonicalSpaceId,
        effectivePageId,
        shouldCreateNewPage,
        plan.preExtractedTitle,
        plan.totalFolders,
        saga,
      );
      for (const dirPath of plan.leafDirs) {
        await this.ensureDirectoryHierarchy(session, dirPath);
      }
      await mapWithConcurrency(
        [...plan.fileTasks],
        HYDRATE_CONCURRENCY,
        async (task) => {
          const existing = await this.resolveExistingNodeByPath(
            session,
            task.normalizedPath,
          );
          if (task.storageType === 'doc')
            await this.hydrateDocEntry(session, task, existing);
          else
            await hydrateFileEntryImpl({
              session,
              task,
              existingNode: existing,
              structureService: this.structureService,
              filestoreService: this.filestoreService,
              resolveExistingNodeByPath: (currentSession, normalizedPath) =>
                this.resolveExistingNodeByPath(currentSession, normalizedPath),
              removeConflictingNode: (currentSession, node, normalizedPath) =>
                this.removeConflictingNode(
                  currentSession,
                  node,
                  normalizedPath,
                ),
              createScopedNode: (currentSession, dto) =>
                this.createScopedNode(currentSession, dto),
            });
        },
      );
      const { rootDocId, rootDocPath, extractedTitle } =
        await this.resolveAndConfigureRootDoc(
          session,
          plan.preferredRootNormalizedPath,
        );
      const candidateDocId =
        plan.candidateRootPath && session.nodesByPath
          ? (session.nodesByPath.get(plan.candidateRootPath)?.docId ?? null)
          : null;
      const firstDocId =
        candidateDocId ?? session.docContents.keys().next().value ?? null;
      const resolvedRootDocId =
        rootDocId || firstDocId || effectivePageId || canonicalSpaceId;
      const finalTitle =
        await this.pageProvisioning.finalizePageAggregateMetadata({
          spaceId: canonicalSpaceId,
          pageId: effectivePageId,
          isNewPage: shouldCreateNewPage,
          rootDocId: rootDocId || firstDocId,
          extractedTitle: extractedTitle || plan.preExtractedTitle,
          defaultTitle: options.defaultTitle,
        });
      if (options.overwrite && effectivePageId && session.prefetched) {
        await this.pruneOverwrittenPageNodes(
          session,
          plan.tasksByPath,
          plan.requiredDirs,
        );
      }
      return new ImportSummaryVo({
        pageId: effectivePageId || resolvedRootDocId,
        projectId: canonicalSpaceId,
        totalEntries: entries.length,
        totalDocs: session.totalDocs,
        totalFiles: session.totalFiles,
        totalFolders: session.totalFolders,
        rootDocId: resolvedRootDocId,
        rootDocPath,
        title: finalTitle,
        skippedFiles: options.skippedFiles ?? [],
      });
    } catch (error) {
      await saga.compensateAll({
        onCompensationError: (_stepName, compensationFailure) => {
          compensationError = compensationFailure;
        },
      });
      if (compensationError) {
        const rollbackFailure = new Error(
          `Page archive hydration failed and rollback was incomplete: ${String(compensationError)}`,
        );
        Object.defineProperty(rollbackFailure, 'cause', {
          value: error,
          enumerable: false,
        });
        throw rollbackFailure;
      }
      throw error;
    }
  }
  private async openHydrationSession(
    projectId: string,
    pageId: string | undefined,
    isNewPage: boolean,
    preExtractedTitle: string | null,
    totalFolders: number,
    saga: SagaRunner,
  ): Promise<HydrationSession> {
    const createdDirs = new Set<string>(['/']);
    let nodesByPath: Map<string, PageNodeEntity> | null = null;
    let prefetched = false;
    if (isNewPage) {
      prefetched = true;
      nodesByPath = new Map();
    } else if (typeof this.structureService.getAllNodes === 'function') {
      const allNodes = await (pageId
        ? this.structureService.getAllNodes(projectId, undefined, pageId)
        : this.structureService.getAllNodes(projectId));
      if (Array.isArray(allNodes)) {
        prefetched = true;
        nodesByPath = new Map();
        for (const n of allNodes) {
          if (n?.path) {
            nodesByPath.set(n.path, n);
            if (n.type === 'FOLDER') createdDirs.add(n.path);
          }
        }
      }
    }
    return {
      projectId,
      pageId,
      isNewPage,
      preExtractedTitle,
      prefetched,
      createdDirs,
      nodesByPath,
      docContents: new Map(),
      titledDocIds: new Set(),
      totalDocs: 0,
      totalFiles: 0,
      totalFolders,
      saga,
    };
  }
  private async pruneOverwrittenPageNodes(
    session: HydrationSession,
    incomingTasks: ReadonlyMap<string, PlannedHydrationTask>,
    requiredDirs: ReadonlySet<string>,
  ): Promise<void> {
    if (!session.nodesByPath) return;
    const existingEntries = Array.from(session.nodesByPath.entries());
    for (const [nodePath, node] of existingEntries) {
      if (node.type !== 'FOLDER' && !incomingTasks.has(nodePath)) {
        await this.removeConflictingNode(session, node, nodePath);
      }
    }
    const requiredDirAndAncestors =
      HydrationPlanner.expandRequiredDirectoryAncestors(requiredDirs);
    const staleFolders = existingEntries
      .filter(
        ([dirPath, node]) =>
          node.type === 'FOLDER' &&
          dirPath !== '/' &&
          !requiredDirAndAncestors.has(dirPath),
      )
      .sort((a, b) => countPosixPathDepth(b[0]) - countPosixPathDepth(a[0]));
    for (const [dirPath, folderNode] of staleFolders) {
      await this.structureService.deleteNode(session.projectId, folderNode.id);
      session.nodesByPath.delete(dirPath);
      session.createdDirs.delete(dirPath);
    }
  }
  private async ensureDirectoryHierarchy(
    session: HydrationSession,
    dirPath: string,
  ): Promise<void> {
    if (session.createdDirs.has(dirPath)) return;
    const existing =
      typeof this.structureService.getNodeByPath === 'function'
        ? await (session.pageId
            ? this.structureService.getNodeByPath(
                session.projectId,
                dirPath,
                session.pageId,
              )
            : this.structureService.getNodeByPath(session.projectId, dirPath))
        : null;
    if (existing?.type === 'FOLDER') {
      session.createdDirs.add(dirPath);
      return;
    }
    const createdNode = await (session.pageId
      ? this.structureService.mkdirp(session.projectId, dirPath, session.pageId)
      : this.structureService.mkdirp(session.projectId, dirPath));
    await session.saga.step(
      `directory ${dirPath}`,
      async () => createdNode,
      async (node) => {
        await this.structureService.deleteNode(session.projectId, node.id);
      },
    );
    let cur = dirPath;
    while (cur && cur !== '/' && cur !== '.') {
      session.createdDirs.add(cur);
      cur = path.posix.dirname(cur);
    }
  }
  private async resolveExistingNodeByPath(
    session: FileHydrationSession,
    normalizedPath: string,
  ): Promise<PageNodeEntity | null> {
    if (session.prefetched && session.nodesByPath)
      return session.nodesByPath.get(normalizedPath) ?? null;
    if (session.nodesByPath?.has(normalizedPath))
      return session.nodesByPath.get(normalizedPath) ?? null;
    return session.pageId
      ? this.structureService.getNodeByPath(
          session.projectId,
          normalizedPath,
          session.pageId,
        )
      : this.structureService.getNodeByPath(session.projectId, normalizedPath);
  }
  private createScopedNode(
    session: FileHydrationSession,
    dto: {
      path: string;
      name: string;
      type: 'DOC' | 'FILE';
      docId?: string;
      fileId?: string;
    },
  ): Promise<PageNodeEntity> {
    return session.pageId
      ? this.structureService.createNode(
          session.projectId,
          { ...dto, pageId: session.pageId },
          session.pageId,
        )
      : this.structureService.createNode(session.projectId, dto);
  }
  private async removeConflictingNode(
    session: FileHydrationSession,
    existingNode: PageNodeEntity,
    normalizedPath: string,
  ): Promise<void> {
    if (existingNode.fileId) {
      await this.filestoreService.deleteFile?.(
        session.projectId,
        existingNode.fileId,
        true,
        session.pageId,
      );
    }
    await this.structureService.deleteNode(session.projectId, existingNode.id);
    session.nodesByPath?.delete(normalizedPath);
  }

  private async publishDocMutation(
    projectId: string,
    docId: string,
    lines: string[],
    version: number,
    fallbackCollab = false,
  ): Promise<void> {
    const policy = { mode: 'overwrite', reason: 'template-hydration' } as const;
    if (this.domainEventBus) {
      await this.domainEventBus.publish({
        type: 'page.document.mutated',
        projectId,
        docId,
        lines,
        version,
        source: 'template-hydration',
        policy,
        occurredAt: Date.now(),
      });
    } else if (fallbackCollab) {
      await this.liveCollab?.applyExternalText(
        projectId,
        docId,
        lines.join('\n'),
        policy,
      );
    }
  }
  private async hydrateDocEntry(
    session: HydrationSession,
    task: PlannedHydrationTask,
    existingNode: PageNodeEntity | null,
  ): Promise<void> {
    const lines = splitNormalizedDocLines(task.entry.decodeText());
    const initialTitle = task.isCandidateRoot
      ? session.preExtractedTitle
      : null;
    if (existingNode && existingNode.type === 'DOC' && existingNode.docId) {
      const existingDocId = existingNode.docId;
      const current = await this.docstoreService.getDoc(
        session.projectId,
        existingDocId,
      );
      if (!current) {
        throw new Error(
          `Document ${existingDocId} referenced by the page node is missing.`,
        );
      }
      const ranges: DocRanges | undefined = initialTitle
        ? { ...(current?.ranges ?? {}), title: initialTitle }
        : undefined;
      const update = await session.saga.step(
        `update document ${existingDocId}`,
        () =>
          this.docstoreService.updateDoc(session.projectId, existingDocId, {
            lines,
            ...(ranges ? { ranges } : {}),
          }),
        async () => {
          await this.docstoreService.updateDoc(
            session.projectId,
            existingDocId,
            {
              lines: current.lines,
              ...(current.ranges ? { ranges: current.ranges } : {}),
            },
          );
        },
      );
      if (initialTitle) session.titledDocIds.add(existingDocId);
      await this.publishDocMutation(
        session.projectId,
        existingDocId,
        lines,
        update.doc.version,
        true,
      );
      session.docContents.set(existingNode.docId, lines);
      session.totalDocs += 1;
      return;
    }
    if (existingNode)
      await this.removeConflictingNode(
        session,
        existingNode,
        task.normalizedPath,
      );
    const assignPageId =
      session.isNewPage &&
      Boolean(session.pageId && isUuid(session.pageId)) &&
      task.isCandidateRoot;
    const doc = await session.saga.step(
      `document ${task.normalizedPath}`,
      () =>
        this.docstoreService.createDoc(session.projectId, {
          ...(assignPageId ? { id: session.pageId } : {}),
          path: task.normalizedPath,
          lines,
          ...(initialTitle ? { ranges: { title: initialTitle } } : {}),
          ...(session.pageId ? { pageId: session.pageId } : {}),
        }),
      async (created) => {
        if (created.id) {
          await this.docstoreService.deleteDoc(session.projectId, created.id, {
            soft: false,
          });
        }
      },
    );
    const docId = doc.id;
    if (!docId) {
      throw new Error('Created doc is missing id');
    }
    if (initialTitle) session.titledDocIds.add(docId);

    const createdNode = await session.saga.step(
      `document node ${task.normalizedPath}`,
      () =>
        this.createScopedNode(session, {
          path: task.normalizedPath,
          name: task.baseName,
          type: 'DOC',
          docId,
        }),
      async (node) => {
        await this.structureService.deleteNode(session.projectId, node.id);
      },
    );
    if (createdNode && session.nodesByPath)
      session.nodesByPath.set(task.normalizedPath, createdNode);

    await this.publishDocMutation(
      session.projectId,
      docId,
      lines,
      doc.version ?? 1,
    );
    session.docContents.set(docId, lines);
    session.totalDocs += 1;
  }

  private async resolveAndConfigureRootDoc(
    session: HydrationSession,
    preferredRootNormalizedPath: string | null,
  ): Promise<{
    rootDocId: string | null;
    rootDocPath: string | null;
    extractedTitle: string | null;
  }> {
    let rootDocId: string | null = null;
    let rootDocPath: string | null = null;

    if (preferredRootNormalizedPath) {
      const match = await this.resolveExistingNodeByPath(
        session,
        preferredRootNormalizedPath,
      );
      if (match && match.type === 'DOC') {
        const updated = await this.structureService.setRootDoc(
          session.projectId,
          match.id,
        );
        rootDocId = updated.docId || updated.id;
        rootDocPath = updated.path;
      }
    }
    if (!rootDocId) {
      const detected = session.pageId
        ? await this.structureService.autoDetectRootDoc(
            session.projectId,
            session.docContents,
            undefined,
            session.pageId,
          )
        : await this.structureService.autoDetectRootDoc(
            session.projectId,
            session.docContents,
          );
      if (detected) {
        rootDocId = detected.docId || detected.id;
        rootDocPath = detected.path;
      }
    }
    if (!rootDocId)
      return { rootDocId: null, rootDocPath: null, extractedTitle: null };

    const rootLines = session.docContents.get(rootDocId);
    const extractedTitle = rootLines
      ? extractLatexTitle(rootLines.join('\n'))
      : null;
    if (rootLines && extractedTitle && !session.titledDocIds.has(rootDocId)) {
      const current = await this.docstoreService.getDoc(
        session.projectId,
        rootDocId,
      );
      if (!current) {
        throw new Error(
          `Root document ${rootDocId} disappeared during archive hydration.`,
        );
      }
      const update = await session.saga.step(
        `set root document title ${rootDocId}`,
        () =>
          this.docstoreService.updateDoc(session.projectId, rootDocId, {
            lines: rootLines,
            ranges: { ...(current.ranges ?? {}), title: extractedTitle },
          }),
        async () => {
          await this.docstoreService.updateDoc(session.projectId, rootDocId, {
            lines: current.lines,
            ...(current.ranges ? { ranges: current.ranges } : {}),
          });
        },
      );
      await this.publishDocMutation(
        session.projectId,
        rootDocId,
        rootLines,
        update.doc.version,
      );
    }
    return { rootDocId, rootDocPath, extractedTitle };
  }
}

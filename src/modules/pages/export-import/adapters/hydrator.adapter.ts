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

const HYDRATE_CONCURRENCY = 6;

interface HydrationSession {
  projectId: string;
  pageId?: string;
  isNewPage: boolean;
  preExtractedTitle: string | null;
  prefetched: boolean;
  createdDirs: Set<string>;
  nodesByPath: Map<string, PageNodeEntity> | null;
  docContents: Map<string, string[]>;
  titledDocIds: Set<string>;
  totalDocs: number;
  totalFiles: number;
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

    await this.liveCollab?.flushDocs(canonicalSpaceId, []).catch(() => []);

    // Phase 1: Pure In-Memory Topological Plan & Page Provisioning
    const plan = HydrationPlanner.plan(entries, {
      preferredRootDoc: options.preferredRootDoc,
      defaultTitle: options.defaultTitle,
    });
    if (shouldCreateNewPage && effectivePageId) {
      await this.pageProvisioning.provisionNewPageAggregate({
        spaceId: canonicalSpaceId,
        pageId: effectivePageId,
        title: plan.initialTitle,
        userId,
      });
    }

    const session = await this.openHydrationSession(
      canonicalSpaceId,
      effectivePageId,
      shouldCreateNewPage,
      plan.preExtractedTitle,
      plan.totalFolders,
    );
    if (options.overwrite && effectivePageId && session.prefetched) {
      await this.pruneOverwrittenPageNodes(
        session,
        plan.tasksByPath,
        plan.requiredDirs,
      );
    }
    for (const dirPath of plan.leafDirs) {
      await this.ensureDirectoryHierarchy(session, dirPath);
    }

    // Phase 2: Bounded Parallel File & Document Hydration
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
        else await this.hydrateFileEntry(session, task, existing);
      },
    );

    // Phase 3: Root Document Configuration & Page Metadata Finalization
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
  }

  private async openHydrationSession(
    projectId: string,
    pageId: string | undefined,
    isNewPage: boolean,
    preExtractedTitle: string | null,
    totalFolders: number,
  ): Promise<HydrationSession> {
    const createdDirs = new Set<string>(['/']);
    let nodesByPath: Map<string, PageNodeEntity> | null = null;
    let prefetched = false;

    if (isNewPage) {
      prefetched = true;
      nodesByPath = new Map();
    } else if (typeof this.structureService.getAllNodes === 'function') {
      const allNodes = await (
        pageId
          ? this.structureService.getAllNodes(projectId, undefined, pageId)
          : this.structureService.getAllNodes(projectId)
      ).catch(() => null);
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
    // Pre-compute all required directory prefixes once: O(D_required * depth)
    // so folder pruning runs in O(D_existing + D_required) instead of O(D_existing * D_required).
    const requiredDirAndAncestors = new Set<string>();
    for (const req of requiredDirs) {
      requiredDirAndAncestors.add(req);
      let idx = req.lastIndexOf('/');
      while (idx > 0) {
        requiredDirAndAncestors.add(req.slice(0, idx));
        idx = req.lastIndexOf('/', idx - 1);
      }
    }

    const staleFolders = existingEntries
      .filter(
        ([dirPath, node]) =>
          node.type === 'FOLDER' &&
          dirPath !== '/' &&
          !requiredDirAndAncestors.has(dirPath),
      )
      .sort((a, b) => countPosixPathDepth(b[0]) - countPosixPathDepth(a[0]));

    for (const [dirPath, folderNode] of staleFolders) {
      await this.structureService
        .deleteNode(session.projectId, folderNode.id)
        .catch(() => undefined);
      session.nodesByPath.delete(dirPath);
      session.createdDirs.delete(dirPath);
    }
  }

  private async ensureDirectoryHierarchy(
    session: HydrationSession,
    dirPath: string,
  ): Promise<void> {
    if (session.createdDirs.has(dirPath)) return;
    await (session.pageId
      ? this.structureService.mkdirp(session.projectId, dirPath, session.pageId)
      : this.structureService.mkdirp(session.projectId, dirPath));
    let cur = dirPath;
    while (cur && cur !== '/' && cur !== '.') {
      session.createdDirs.add(cur);
      cur = path.posix.dirname(cur);
    }
  }

  private async resolveExistingNodeByPath(
    session: HydrationSession,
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
    session: HydrationSession,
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
    session: HydrationSession,
    existingNode: PageNodeEntity,
    normalizedPath: string,
  ): Promise<void> {
    if (existingNode.fileId) {
      await this.filestoreService
        .deleteFile?.(session.projectId, existingNode.fileId, true)
        .catch(() => undefined);
    }
    await this.structureService
      .deleteNode(session.projectId, existingNode.id)
      .catch(() => undefined);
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
      await this.liveCollab
        ?.applyExternalText(projectId, docId, lines.join('\n'), policy)
        .catch(() => undefined);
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
      const current = await this.docstoreService
        .getDoc(session.projectId, existingNode.docId)
        .catch(() => null);
      const nextVersion = (current?.version ?? 0) + 1;
      const ranges: DocRanges | undefined = initialTitle
        ? { ...(current?.ranges ?? {}), title: initialTitle }
        : undefined;
      await this.docstoreService.updateDoc(
        session.projectId,
        existingNode.docId,
        { lines, version: nextVersion, ...(ranges ? { ranges } : {}) },
      );
      if (initialTitle) session.titledDocIds.add(existingNode.docId);
      await this.publishDocMutation(
        session.projectId,
        existingNode.docId,
        lines,
        nextVersion,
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
    const doc = await this.docstoreService.createDoc(session.projectId, {
      ...(assignPageId ? { id: session.pageId } : {}),
      path: task.normalizedPath,
      lines,
      ...(initialTitle ? { ranges: { title: initialTitle } } : {}),
      ...(session.pageId ? { pageId: session.pageId } : {}),
    });
    const docId = doc.id;
    if (!docId) {
      throw new Error('Created doc is missing id');
    }
    if (initialTitle) session.titledDocIds.add(docId);

    const createdNode = await this.createScopedNode(session, {
      path: task.normalizedPath,
      name: task.baseName,
      type: 'DOC',
      docId,
    });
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

  private async hydrateFileEntry(
    session: HydrationSession,
    task: PlannedHydrationTask,
    existingNode: PageNodeEntity | null,
  ): Promise<void> {
    const uploadName = task.cleanRelPath || task.baseName;
    const uploadOpts = session.pageId
      ? { pageId: session.pageId, syncStructureNode: false }
      : { syncStructureNode: false };

    if (existingNode && existingNode.type === 'FILE') {
      const prevId = existingNode.fileId;
      const file = await this.filestoreService.uploadFileFromBuffer(
        session.projectId,
        uploadName,
        task.entry.data,
        task.mimeType,
        uploadOpts,
      );
      const hash = file.hash?.getValue() ?? String(file.hash);
      await this.structureService
        .updateNodeFileId(
          session.projectId,
          existingNode.id,
          file.id,
          task.entry.data.length,
          hash,
        )
        .catch(async () => {
          const recheck = await this.resolveExistingNodeByPath(
            session,
            task.normalizedPath,
          );
          if (recheck)
            await this.structureService.updateNodeFileId(
              session.projectId,
              recheck.id,
              file.id,
              task.entry.data.length,
              hash,
            );
        });
      if (prevId && prevId !== file.id)
        await this.filestoreService
          .deleteFile?.(session.projectId, prevId, true)
          .catch(() => undefined);
      session.totalFiles += 1;
      return;
    }

    if (existingNode)
      await this.removeConflictingNode(
        session,
        existingNode,
        task.normalizedPath,
      );
    const file = await this.filestoreService.uploadFileFromBuffer(
      session.projectId,
      uploadName,
      task.entry.data,
      task.mimeType,
      uploadOpts,
    );
    const alreadyCreated = session.prefetched
      ? null
      : ((await this.resolveExistingNodeByPath(session, task.normalizedPath)) ??
        (file?.id
          ? await this.structureService
              .getNodeById(session.projectId, file.id)
              .catch(() => null)
          : null));

    if (!alreadyCreated) {
      const created = await this.createScopedNode(session, {
        path: task.normalizedPath,
        name: task.baseName,
        type: 'FILE',
        fileId: file.id,
      }).catch(() => undefined);
      if (created && session.nodesByPath)
        session.nodesByPath.set(task.normalizedPath, created);
    } else if (session.nodesByPath) {
      session.nodesByPath.set(task.normalizedPath, alreadyCreated);
    }
    session.totalFiles += 1;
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
      const current = await this.docstoreService
        .getDoc(session.projectId, rootDocId)
        .catch(() => null);
      if (current) {
        const nextVersion = (current.version ?? 0) + 1;
        await this.docstoreService
          .updateDoc(session.projectId, rootDocId, {
            lines: rootLines,
            version: nextVersion,
            ranges: { ...(current.ranges ?? {}), title: extractedTitle },
          })
          .catch(() => undefined);
        await this.publishDocMutation(
          session.projectId,
          rootDocId,
          rootLines,
          nextVersion,
        );
      }
    }
    return { rootDocId, rootDocPath, extractedTitle };
  }
}

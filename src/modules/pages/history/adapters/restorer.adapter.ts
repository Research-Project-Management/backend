/**
 * history/adapters/restorer.adapter.ts
 * Driven Cross-Context Adapter restoring full page snapshots and individual files
 * with bounded concurrency (RESTORE_CONCURRENCY = 10) for 500-file scale.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as pathPosix from 'node:path/posix';
import {
  DistributedLockService,
  PrismaService,
  mapWithConcurrency,
} from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import { type IFilesPort } from '@/modules/files/types/files.type';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  PageDomainEventBus,
  PagesDomainError,
  ensureCanonicalPageId,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { FilestoreService } from '@/modules/pages/filestore';
import {
  StructureRepository,
  StructureService,
  type PageNodeEntity,
} from '@/modules/pages/structure';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { HistoryRepository } from '../history.repository';
import { SnapshotCollectorAdapter } from './collector.adapter';
import { Snapshot } from '../domain/snapshot';
import {
  RestorerDeps,
  createTreeNodeSilent,
  deleteTreeNodeSilent,
  ensureParentDirSilent,
  restorePinnedBinaryFile,
  setRootDocSilent,
  syncRestoredFileNode,
  undeleteDocRecord,
} from './restorer-node-cas.helper';
import {
  type RestoreSingleFileResult,
  createPreRestoreSafetySnapshot,
  publishOrSyncRestoredDoc,
  restoreOrCreateDoc,
  restoreSingleFileToStateHelper,
} from './restorer-single-file.helper';

export type { RestoreSingleFileResult };

export const RESTORE_CONCURRENCY = 10;

export interface RestoreResult {
  restoredFilesCount: number;
  restoredDocIds: string[];
}

@Injectable()
export class SnapshotRestorerAdapter {
  private readonly logger = new Logger(SnapshotRestorerAdapter.name);
  private readonly liveCollab: LiveCollaborationPort;

  constructor(
    private readonly structureService: StructureService,
    private readonly docstoreService: DocstoreService,
    @Optional()
    private readonly distributedLock?: DistributedLockService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly domainEventBus?: PageDomainEventBus,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
    @Optional()
    private readonly historyRepository?: HistoryRepository,
    @Optional()
    private readonly filestoreService?: FilestoreService,
    @Optional()
    private readonly collector?: SnapshotCollectorAdapter,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional()
    private readonly structureRepository?: StructureRepository,
    @Optional()
    private readonly realtimeService?: RealtimeFacade,
  ) {
    this.liveCollab = liveCollab ?? NOOP_LIVE_COLLABORATION;
  }

  private getDeps(): RestorerDeps {
    return {
      structureService: this.structureService,
      structureRepository: this.structureRepository,
      docstoreService: this.docstoreService,
      liveCollab: this.liveCollab,
      logger: this.logger,
      prisma: this.prisma,
      domainEventBus: this.domainEventBus,
      historyRepository: this.historyRepository,
      filestoreService: this.filestoreService,
      collector: this.collector,
      filesPort: this.filesPort,
      realtimeService: this.realtimeService,
    };
  }

  public async restoreToState(
    projectId: string,
    snapshot: Snapshot,
    pageId?: string,
  ): Promise<RestoreResult> {
    const resolvedPageId =
      pageId ??
      snapshot.pageId ??
      (this.prisma
        ? await ensureCanonicalPageId(this.prisma, projectId).catch(
            () => undefined,
          )
        : undefined);
    const restoreAction = async () =>
      this.executeRestoreWorkflow(projectId, snapshot, resolvedPageId);

    if (this.distributedLock) {
      const lockResource = `pages:restore:${projectId}:${resolvedPageId ?? 'default'}`;
      const lockedResult = await this.distributedLock.withLock(
        lockResource,
        60_000,
        restoreAction,
      );
      if (lockedResult === null) {
        throw new PagesDomainError(
          `Another snapshot restore is already in progress for page "${resolvedPageId ?? projectId}"`,
          {
            code: 'RESTORE_LOCK_CONTENDED',
            statusCode: 409,
            details: { projectId, pageId: resolvedPageId ?? null },
          },
        );
      }
      return lockedResult;
    }
    return restoreAction();
  }

  private async executeRestoreWorkflow(
    projectId: string,
    snapshot: Snapshot,
    pageId?: string,
  ): Promise<RestoreResult> {
    const deps = this.getDeps();
    const targetPageId = pageId ?? snapshot.pageId;
    const currentNodes = await this.structureService.getAllNodes(
      projectId,
      undefined,
      targetPageId,
    );
    const activeDocIds = currentNodes
      .filter((n) => n.docId)
      .map((n) => n.docId as string);

    await this.liveCollab.flushDocs(projectId, activeDocIds).catch((err) => {
      this.logger.warn(
        `Failed to flush project ${projectId} prior to restore: ${err}`,
      );
      return [];
    });

    await createPreRestoreSafetySnapshot(
      deps,
      projectId,
      snapshot,
      targetPageId,
    );

    const currentByPath = new Map<string, PageNodeEntity>(
      currentNodes.map((n: PageNodeEntity) => [n.path, n]),
    );
    const snapshotFiles = snapshot.files;
    const evictedDocIds: string[] = [];

    const requiredFolders = new Set<string>();
    for (const filePath of snapshotFiles.keys()) {
      let dir = pathPosix.dirname(filePath);
      while (dir && dir !== '.' && dir !== '/') {
        requiredFolders.add(dir);
        dir = pathPosix.dirname(dir);
      }
    }

    const postSnapshotFileNodes = currentNodes.filter(
      (node) => !node.isFolder() && !snapshotFiles.has(node.path),
    );
    for (const removedNode of postSnapshotFileNodes) {
      if (removedNode.docId) evictedDocIds.push(removedNode.docId);
    }

    if (postSnapshotFileNodes.length > 0) {
      await mapWithConcurrency(
        postSnapshotFileNodes,
        RESTORE_CONCURRENCY,
        async (node) => {
          try {
            await deleteTreeNodeSilent(deps, projectId, node, targetPageId);
          } catch (err) {
            this.logger.warn(
              `Could not delete post-snapshot node ${node.path} (${node.id}): ${err}`,
            );
          }
        },
      );
    }

    const orphanFolders = currentNodes
      .filter(
        (node) =>
          node.isFolder() &&
          node.path !== '/' &&
          !requiredFolders.has(node.path),
      )
      .sort((a, b) => b.path.length - a.path.length);

    if (orphanFolders.length > 0) {
      const foldersByDepth = new Map<number, PageNodeEntity[]>();
      for (const folder of orphanFolders) {
        const depth = folder.path.split('/').filter(Boolean).length;
        const list = foldersByDepth.get(depth);
        if (list) list.push(folder);
        else foldersByDepth.set(depth, [folder]);
      }
      const depthsDesc = Array.from(foldersByDepth.keys()).sort((a, b) => b - a);
      for (const depth of depthsDesc) {
        await mapWithConcurrency(
          foldersByDepth.get(depth) ?? [],
          RESTORE_CONCURRENCY,
          async (folder) => {
            try {
              await deleteTreeNodeSilent(deps, projectId, folder, targetPageId);
            } catch (err) {
              this.logger.warn(
                `Could not delete post-snapshot folder ${folder.path} (${folder.id}): ${err}`,
              );
            }
          },
        );
      }
    }

    const folderIdByPath = new Map<string, string>();
    const ensuredParentDirs = new Set<string>(['/']);
    for (const node of currentNodes) {
      if (node.isFolder() && requiredFolders.has(node.path)) {
        ensuredParentDirs.add(node.path);
        folderIdByPath.set(node.path, node.id);
      }
    }

    const missingFoldersAsc = Array.from(requiredFolders)
      .filter((dir) => !ensuredParentDirs.has(dir))
      .sort((a, b) => a.length - b.length);
    for (const dir of missingFoldersAsc) {
      if (ensuredParentDirs.has(dir)) continue;
      try {
        await ensureParentDirSilent(
          deps,
          projectId,
          dir,
          targetPageId,
          folderIdByPath,
          ensuredParentDirs,
        );
      } catch (err) {
        this.logger.warn(`Could not ensure directory ${dir}: ${err}`);
      }
    }

    let rootNodeIdToSet: string | null = null;
    const perFileResults = await mapWithConcurrency(
      Array.from(snapshotFiles.entries()),
      RESTORE_CONCURRENCY,
      async ([filePath, fileVo]) => {
        const fileName = pathPosix.basename(filePath);
        const parentDir = pathPosix.dirname(filePath);
        const parentId =
          parentDir && parentDir !== '.' && parentDir !== '/'
            ? (folderIdByPath.get(parentDir) ?? null)
            : null;
        const existingNode = currentByPath.get(filePath);

        if (fileVo.type === 'doc') {
          const lines = fileVo.lines || [''];
          let docIdToSync: string | null = null;
          let syncedRev: number | undefined;
          let syncedVersion: number | undefined;
          let evictedDocId: string | null = null;

          await undeleteDocRecord(this.prisma, projectId, fileVo.docId);

          if (existingNode && existingNode.isDoc() && existingNode.docId) {
            await undeleteDocRecord(
              this.prisma,
              projectId,
              existingNode.docId,
            );
            const updated = await this.docstoreService.updateDoc(
              projectId,
              existingNode.docId,
              { lines },
            );
            syncedRev = updated?.rev ?? updated?.doc?.rev;
            syncedVersion = updated?.doc?.version;
            docIdToSync = existingNode.docId;
            if (fileVo.isRootDoc) rootNodeIdToSet = existingNode.id;
          } else {
            if (existingNode) {
              if (existingNode.docId) evictedDocId = existingNode.docId;
              await deleteTreeNodeSilent(
                deps,
                projectId,
                existingNode,
                targetPageId,
              );
            }

            const { docId, rev, version } = await restoreOrCreateDoc(
              this.docstoreService,
              projectId,
              filePath,
              lines,
              fileVo.docId,
              targetPageId,
            );
            syncedRev = rev;
            syncedVersion = version;
            docIdToSync = docId;

            const newNode = await createTreeNodeSilent(
              deps,
              projectId,
              {
                name: fileName,
                path: filePath,
                type: 'DOC',
                parentId,
                docId: docId ?? undefined,
                isRootDoc: fileVo.isRootDoc,
              },
              targetPageId,
            );
            if (fileVo.isRootDoc) rootNodeIdToSet = newNode.id;
          }

          if (docIdToSync) {
            await publishOrSyncRestoredDoc(
              deps,
              projectId,
              docIdToSync,
              lines,
              syncedRev,
              syncedVersion,
            );
          }

          return { restoredDocId: docIdToSync, evictedDocId };
        }

        if (fileVo.type === 'file' && (fileVo.fileId || fileVo.storageKey)) {
          const restoredFileId = await restorePinnedBinaryFile(
            deps,
            projectId,
            filePath,
            fileVo,
            targetPageId,
          );
          let evictedDocId: string | null = null;
          if (restoredFileId) {
            if (
              existingNode?.docId &&
              (existingNode.type !== 'FILE' ||
                existingNode.fileId !== restoredFileId)
            ) {
              evictedDocId = existingNode.docId;
            }
            await syncRestoredFileNode(deps, {
              projectId,
              fileName,
              filePath,
              parentId,
              restoredFileId,
              fileVo,
              existingNode: existingNode ?? null,
              targetPageId,
              silent: true,
            });
          }
          return { restoredDocId: null, evictedDocId };
        }

        return { restoredDocId: null, evictedDocId: null };
      },
    );

    if (rootNodeIdToSet) {
      await setRootDocSilent(deps, projectId, rootNodeIdToSet);
    }

    const restoredDocIds: string[] = [];
    for (const item of perFileResults) {
      if (item.restoredDocId) restoredDocIds.push(item.restoredDocId);
      if (item.evictedDocId) evictedDocIds.push(item.evictedDocId);
    }

    if (this.domainEventBus) {
      await this.domainEventBus.publish({
        type: 'manuscript.history.restored',
        projectId,
        pageId: targetPageId,
        version: snapshot.version,
        restoredDocIds,
        evictedDocIds,
        occurredAt: Date.now(),
      });
    }

    this.realtimeService?.broadcastFileTreeChange(projectId, {
      action: 'restore',
      node: {
        pageId: targetPageId ?? null,
        version: snapshot.version,
      },
    });

    return {
      restoredFilesCount: snapshotFiles.size,
      restoredDocIds,
    };
  }

  public async restoreSingleFileToState(
    projectId: string,
    snapshot: Snapshot,
    pathname: string,
    hintFileId?: string,
    pageId?: string,
  ): Promise<RestoreSingleFileResult> {
    return restoreSingleFileToStateHelper(
      this.getDeps(),
      projectId,
      snapshot,
      pathname,
      hintFileId,
      pageId,
    );
  }
}

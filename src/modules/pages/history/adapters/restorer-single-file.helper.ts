/**
 * history/adapters/restorer-single-file.helper.ts
 * Document restore/create, live collaboration sync, pre-restore safety backup,
 * and single-file restoration helpers for SnapshotRestorerAdapter.
 */

import * as pathPosix from 'node:path/posix';
import { DocstoreService } from '@/modules/pages/docstore';
import { HistoryRepository } from '../history.repository';
import { Snapshot } from '../domain/snapshot';
import { SnapshotFileNotFoundException } from '../domain/errors';
import { SnapshotCollectorAdapter } from './collector.adapter';
import {
  RestorerDeps,
  restorePinnedBinaryFile,
  syncRestoredFileNode,
  undeleteDocRecord,
} from './restorer-node-cas.helper';

export interface RestoreSingleFileResult {
  path: string;
  docId?: string | null;
  fileId?: string | null;
  content?: string;
  rev?: number;
}

export async function restoreOrCreateDoc(
  docstoreService: DocstoreService,
  projectId: string,
  filePath: string,
  lines: string[],
  candidateDocId?: string | null,
  pageId?: string,
): Promise<{
  docId: string | null;
  rev?: number;
  version?: number;
}> {
  let targetDocId = candidateDocId ?? null;
  let syncedRev: number | undefined;
  let syncedVersion: number | undefined;

  if (targetDocId) {
    const updated = await docstoreService
      .updateDoc(projectId, targetDocId, { lines })
      .catch(() => {
        targetDocId = null;
        return null;
      });
    if (updated) {
      syncedRev = updated.rev ?? updated.doc?.rev;
      syncedVersion = updated.doc?.version;
    }
  }

  if (!targetDocId) {
    const createdDoc = await docstoreService.createDoc(projectId, {
      path: filePath,
      lines,
      ...(pageId ? { pageId } : {}),
    });
    const createdRef = createdDoc as {
      id?: string;
      _id?: string;
      rev?: number;
      version?: number;
    };
    targetDocId = createdRef.id || createdRef._id || null;
    syncedRev = createdRef.rev;
    syncedVersion = createdRef.version;
  }

  return { docId: targetDocId, rev: syncedRev, version: syncedVersion };
}

export async function publishOrSyncRestoredDoc(
  deps: Pick<RestorerDeps, 'domainEventBus' | 'liveCollab'>,
  projectId: string,
  docId: string,
  lines: string[],
  rev?: number,
  version?: number,
): Promise<void> {
  const policy = { mode: 'overwrite', reason: 'history-restore' } as const;
  if (deps.domainEventBus) {
    await deps.domainEventBus.publish({
      type: 'manuscript.document.mutated',
      projectId,
      docId,
      lines,
      policy,
      rev,
      version,
      source: 'history-restore',
      occurredAt: Date.now(),
    });
  } else {
    await deps.liveCollab
      .applyExternalText(projectId, docId, lines.join('\n'), policy)
      .catch(() => false);
  }
}

export async function createPreRestoreSafetySnapshot(
  deps: RestorerDeps,
  projectId: string,
  snapshot: Snapshot,
  targetPageId?: string,
): Promise<void> {
  const resolvedHistoryRepo =
    deps.historyRepository ??
    (deps.prisma
      ? new HistoryRepository(deps.prisma, deps.filesPort)
      : undefined);
  if (!resolvedHistoryRepo) return;

  try {
    const collector =
      deps.collector ??
      new SnapshotCollectorAdapter(
        deps.structureService,
        deps.docstoreService,
        deps.filestoreService,
        deps.liveCollab,
        undefined,
        deps.filesPort,
      );
    const backupFilesMap = await collector.collectCurrentState(
      projectId,
      targetPageId,
    );
    if (backupFilesMap.size === 0) return;

    const latestVersion = await resolvedHistoryRepo.getLatestVersion(
      projectId,
      targetPageId,
    );
    const safetySnapshot = Snapshot.create({
      projectId,
      spaceId: projectId,
      pageId: targetPageId,
      version: latestVersion + 1,
      summary: `Pre-restore automatic safety snapshot before restoring to v${snapshot.version}`,
      isAutomatic: true,
      files: backupFilesMap,
    });
    await resolvedHistoryRepo.saveSnapshot(safetySnapshot);
  } catch (backupErr) {
    deps.logger.warn(
      'Could not create pre-restore safety snapshot: ' + String(backupErr),
    );
  }
}

export async function restoreSingleFileToStateHelper(
  deps: RestorerDeps,
  projectId: string,
  snapshot: Snapshot,
  pathname: string,
  hintFileId?: string,
  pageId?: string,
): Promise<RestoreSingleFileResult> {
  const targetPageId = pageId ?? snapshot.pageId;
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const fileVo =
    snapshot.getFile(normalizedPath) ??
    Array.from(snapshot.files.values()).find(
      (f) =>
        f.path === normalizedPath ||
        f.path.replace(/^\/+/, '') === normalizedPath.replace(/^\/+/, '') ||
        (hintFileId && (f.docId === hintFileId || f.fileId === hintFileId)),
    ) ??
    null;

  if (!fileVo) {
    throw new SnapshotFileNotFoundException(pathname, snapshot.version);
  }

  const targetPath = fileVo.path;
  const fileName = pathPosix.basename(targetPath);
  const parentDir = pathPosix.dirname(targetPath);

  if (parentDir && parentDir !== '.' && parentDir !== '/') {
    try {
      await deps.structureService.mkdirp(projectId, parentDir, targetPageId);
    } catch (err) {
      deps.logger.warn(`Could not ensure directory ${parentDir}: ${err}`);
    }
  }

  const currentNodes = await deps.structureService.getAllNodes(
    projectId,
    undefined,
    targetPageId,
  );
  const existingNode =
    currentNodes.find(
      (n) =>
        n.path === targetPath ||
        n.path.replace(/^\/+/, '') === targetPath.replace(/^\/+/, ''),
    ) ?? null;

  if (fileVo.type === 'doc') {
    const lines = fileVo.lines || [''];
    const content = lines.join('\n');
    let docIdToSync: string | null = null;
    let syncedRev: number | undefined;
    let syncedVersion: number | undefined;

    if (existingNode?.docId) {
      await deps.liveCollab
        .flushDocs(projectId, [existingNode.docId])
        .catch(() => []);
    }

    await undeleteDocRecord(deps.prisma, projectId, fileVo.docId);

    if (existingNode && existingNode.isDoc() && existingNode.docId) {
      await undeleteDocRecord(deps.prisma, projectId, existingNode.docId);
      const updated = await deps.docstoreService.updateDoc(
        projectId,
        existingNode.docId,
        { lines },
      );
      syncedRev = updated?.rev ?? updated?.doc?.rev;
      syncedVersion = updated?.doc?.version;
      docIdToSync = existingNode.docId;
    } else {
      if (existingNode) {
        await deps.structureService.deleteNode(projectId, existingNode.id);
      }

      const { docId, rev, version } = await restoreOrCreateDoc(
        deps.docstoreService,
        projectId,
        targetPath,
        lines,
        fileVo.docId ?? hintFileId,
        targetPageId,
      );
      docIdToSync = docId;
      syncedRev = rev;
      syncedVersion = version;

      await deps.structureService.createNode(
        projectId,
        {
          name: fileName,
          path: targetPath,
          type: 'DOC',
          docId: docId ?? undefined,
          isRootDoc: fileVo.isRootDoc,
        },
        targetPageId,
      );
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

    return {
      path: targetPath,
      docId: docIdToSync,
      content,
      rev: syncedRev,
    };
  }

  if (fileVo.type === 'file' && (fileVo.fileId || fileVo.storageKey)) {
    const restoredFileId = await restorePinnedBinaryFile(
      deps,
      projectId,
      targetPath,
      fileVo,
      targetPageId,
    );
    if (restoredFileId) {
      await syncRestoredFileNode(deps, {
        projectId,
        fileName,
        filePath: targetPath,
        restoredFileId,
        fileVo,
        existingNode,
        targetPageId,
        silent: false,
      });
    }
    return {
      path: targetPath,
      fileId: restoredFileId,
    };
  }

  return { path: targetPath };
}

/**
 * history/adapters/restorer-node-cas.helper.ts
 * Tree-node silent mutations and pinned binary CAS/quota restoration helpers
 * shared by SnapshotRestorerAdapter.
 */

import { Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import * as pathPosix from 'node:path/posix';
import { PrismaService, isUuid } from '@/core';
import { type IFilesPort } from '@/modules/files/types/files.type';
import {
  LiveCollaborationPort,
  PageDomainEventBus,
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
import {
  HistoryRepository,
  resolveCasFileBlobId,
} from '../history.repository';
import { SnapshotCollectorAdapter } from './collector.adapter';
import { FileSnapshotVo } from '../domain/snapshot';

export interface RestorerDeps {
  structureService: StructureService;
  structureRepository?: StructureRepository;
  docstoreService: DocstoreService;
  liveCollab: LiveCollaborationPort;
  logger: Logger;
  prisma?: PrismaService;
  domainEventBus?: PageDomainEventBus;
  historyRepository?: HistoryRepository;
  filestoreService?: FilestoreService;
  collector?: SnapshotCollectorAdapter;
  filesPort?: IFilesPort;
  realtimeService?: RealtimeFacade;
}

const RESTORE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.eps': 'application/postscript',
};

function inferMimeFromPath(filePath: string): string {
  const ext = pathPosix.extname(filePath).toLowerCase();
  return RESTORE_MIME_MAP[ext] || 'application/octet-stream';
}

export async function deleteTreeNodeSilent(
  deps: RestorerDeps,
  projectId: string,
  node: PageNodeEntity,
  targetPageId?: string,
): Promise<void> {
  if (deps.structureRepository) {
    await deps.structureRepository.deleteSubtree(
      projectId,
      node.path,
      targetPageId ?? node.pageId ?? null,
    );
    return;
  }
  await deps.structureService.deleteNode(projectId, node.id);
}

export async function ensureParentDirSilent(
  deps: RestorerDeps,
  projectId: string,
  parentDir: string,
  targetPageId: string | undefined,
  folderIdByPath: Map<string, string>,
  ensuredParentDirs: Set<string>,
): Promise<void> {
  if (!deps.structureRepository) {
    await deps.structureService.mkdirp(projectId, parentDir, targetPageId);
    let cur = parentDir;
    while (cur && cur !== '.' && cur !== '/') {
      ensuredParentDirs.add(cur);
      cur = pathPosix.dirname(cur);
    }
    return;
  }

  const segments = parentDir.split('/').filter(Boolean);
  let curPath = '';
  let parentId: string | null = null;

  for (const segment of segments) {
    curPath = `${curPath}/${segment}`;
    const knownId = folderIdByPath.get(curPath);
    if (knownId) {
      parentId = knownId;
      ensuredParentDirs.add(curPath);
      continue;
    }

    let found = await deps.structureRepository.findByPath(
      projectId,
      curPath,
      targetPageId,
    );
    if (!found) {
      found = await deps.structureRepository.createNode({
        projectId,
        ...(targetPageId ? { pageId: targetPageId } : {}),
        parentId,
        type: 'FOLDER',
        name: segment,
        path: curPath,
      });
    }
    parentId = found.id;
    folderIdByPath.set(curPath, found.id);
    ensuredParentDirs.add(curPath);
  }
}

export async function createTreeNodeSilent(
  deps: RestorerDeps,
  projectId: string,
  input: {
    name: string;
    path: string;
    type: 'DOC' | 'FILE';
    parentId?: string | null;
    docId?: string;
    fileId?: string;
    isRootDoc?: boolean;
  },
  targetPageId?: string,
): Promise<PageNodeEntity> {
  if (deps.structureRepository) {
    return deps.structureRepository.createNode({
      projectId,
      ...(targetPageId ? { pageId: targetPageId } : {}),
      parentId: input.parentId ?? null,
      type: input.type,
      name: input.name,
      path: input.path,
      docId: input.docId,
      fileId: input.fileId,
      isRootDoc: input.isRootDoc,
    });
  }
  return deps.structureService.createNode(
    projectId,
    {
      name: input.name,
      path: input.path,
      type: input.type,
      docId: input.docId,
      fileId: input.fileId,
      isRootDoc: input.isRootDoc,
    },
    targetPageId,
  );
}

export async function setRootDocSilent(
  deps: RestorerDeps,
  projectId: string,
  nodeId: string,
): Promise<void> {
  if (deps.structureRepository) {
    await deps.structureRepository.setRootDoc(projectId, nodeId);
    return;
  }
  if (typeof deps.structureService.setRootDoc === 'function') {
    await deps.structureService.setRootDoc(projectId, nodeId);
  }
}

export async function syncRestoredFileNode(
  deps: RestorerDeps,
  params: {
    projectId: string;
    fileName: string;
    filePath: string;
    parentId?: string | null;
    restoredFileId: string;
    fileVo: FileSnapshotVo;
    existingNode: PageNodeEntity | null;
    targetPageId?: string;
    silent: boolean;
  },
): Promise<void> {
  const {
    projectId,
    fileName,
    filePath,
    parentId,
    restoredFileId,
    fileVo,
    existingNode,
    targetPageId,
    silent,
  } = params;

  if (existingNode) {
    if (
      existingNode.type !== 'FILE' ||
      existingNode.fileId !== restoredFileId
    ) {
      if (silent) {
        await deleteTreeNodeSilent(deps, projectId, existingNode, targetPageId);
        await createTreeNodeSilent(
          deps,
          projectId,
          {
            name: fileName,
            path: filePath,
            type: 'FILE',
            parentId,
            fileId: restoredFileId,
          },
          targetPageId,
        );
      } else {
        await deps.structureService.deleteNode(projectId, existingNode.id);
        await deps.structureService.createNode(
          projectId,
          {
            name: fileName,
            path: filePath,
            type: 'FILE',
            fileId: restoredFileId,
          },
          targetPageId,
        );
      }
      return;
    }

    if (silent && deps.structureRepository) {
      await deps.structureRepository
        .updateNodeFileId(
          projectId,
          existingNode.id,
          restoredFileId,
          fileVo.sizeBytes,
          fileVo.hash || null,
        )
        .catch(() => undefined);
    } else if (typeof deps.structureService.updateNodeFileId === 'function') {
      await deps.structureService
        .updateNodeFileId(
          projectId,
          existingNode.id,
          restoredFileId,
          fileVo.sizeBytes,
          fileVo.hash || null,
        )
        .catch(() => undefined);
    }
    return;
  }

  if (silent) {
    await createTreeNodeSilent(
      deps,
      projectId,
      {
        name: fileName,
        path: filePath,
        type: 'FILE',
        parentId,
        fileId: restoredFileId,
      },
      targetPageId,
    );
  } else {
    await deps.structureService.createNode(
      projectId,
      {
        name: fileName,
        path: filePath,
        type: 'FILE',
        fileId: restoredFileId,
      },
      targetPageId,
    );
  }
}

export async function undeleteDocRecord(
  prisma: PrismaService | undefined,
  projectId: string,
  docId?: string | null,
): Promise<void> {
  if (!docId || !prisma?.pageDoc?.updateMany) return;
  await prisma.pageDoc
    .updateMany({
      where: { id: docId, spaceId: projectId },
      data: { deletedAt: null },
    })
    .catch(() => undefined);
}

export async function undeleteFileRecord(
  deps: Pick<RestorerDeps, 'prisma' | 'filestoreService'>,
  projectId: string,
  fileId?: string | null,
): Promise<void> {
  if (!fileId) return;
  if (deps.filestoreService?.restoreFile) {
    const restored = await deps.filestoreService
      .restoreFile(projectId, fileId)
      .catch(() => false);
    if (restored) return;
  }
  if (!deps.prisma?.pageFile?.updateMany) return;
  await deps.prisma.pageFile
    .updateMany({
      where: { id: fileId, spaceId: projectId },
      data: { deletedAt: null },
    })
    .catch(() => undefined);
}

export async function restorePinnedBinaryFile(
  deps: RestorerDeps,
  projectId: string,
  filePath: string,
  fileVo: FileSnapshotVo,
  targetPageId?: string,
): Promise<string | null> {
  let pinnedStorageKey = fileVo.storageKey?.trim() || null;
  const pinnedHash = (fileVo.hash || '').trim();
  let pinnedSizeBytes = fileVo.sizeBytes;

  if (
    !pinnedStorageKey &&
    pinnedHash &&
    deps.historyRepository?.findBlobInSpace
  ) {
    const blobRecord = await deps.historyRepository
      .findBlobInSpace(projectId, pinnedHash)
      .catch(() => null);
    if (blobRecord?.storageKey) {
      pinnedStorageKey = blobRecord.storageKey.trim();
      pinnedSizeBytes = pinnedSizeBytes || blobRecord.sizeBytes;
    }
  }

  if (!pinnedStorageKey || !deps.prisma?.pageFile) {
    await undeleteFileRecord(deps, projectId, fileVo.fileId);
    return fileVo.fileId ?? null;
  }

  const targetBlobId = await resolveCasFileBlobId(deps.prisma, deps.filesPort, {
    blobId: fileVo.blobId,
    storageKey: pinnedStorageKey,
    contentHash: fileVo.hash,
  });
  const relPath = filePath.replace(/^\/+/, '');

  const existingFile =
    fileVo.fileId && isUuid(fileVo.fileId) && deps.prisma.pageFile.findFirst
      ? await Promise.resolve(
          deps.prisma.pageFile.findFirst({
            where: { id: fileVo.fileId, spaceId: projectId },
            select: {
              id: true,
              blobId: true,
              storageKey: true,
              hash: true,
              sizeBytes: true,
              rev: true,
              deletedAt: true,
            },
          }),
        ).catch(() => null)
      : null;

  if (existingFile) {
    const wasDeleted = existingFile.deletedAt !== null;
    const blobChanged =
      existingFile.storageKey !== pinnedStorageKey ||
      existingFile.blobId !== targetBlobId ||
      Boolean(pinnedHash && existingFile.hash.trim() !== pinnedHash);

    const netBytesDelta = wasDeleted
      ? BigInt(pinnedSizeBytes)
      : BigInt(pinnedSizeBytes) - BigInt(existingFile.sizeBytes ?? 0);

    if (
      netBytesDelta > 0n &&
      typeof deps.filesPort?.reserveQuota === 'function'
    ) {
      await deps.filesPort
        .reserveQuota(projectId, netBytesDelta)
        .catch(() => undefined);
    } else if (
      netBytesDelta < 0n &&
      typeof deps.filesPort?.releaseQuota === 'function'
    ) {
      await deps.filesPort
        .releaseQuota(projectId, -netBytesDelta)
        .catch(() => undefined);
    }

    if (wasDeleted) {
      if (targetBlobId && typeof deps.filesPort?.acquireBlob === 'function') {
        await deps.filesPort.acquireBlob(targetBlobId).catch(() => null);
      }
    } else if (blobChanged) {
      if (
        targetBlobId &&
        targetBlobId !== existingFile.blobId &&
        typeof deps.filesPort?.acquireBlob === 'function'
      ) {
        await deps.filesPort.acquireBlob(targetBlobId).catch(() => null);
      }
      if (
        existingFile.blobId &&
        existingFile.blobId !== targetBlobId &&
        typeof deps.filesPort?.releaseBlob === 'function'
      ) {
        await deps.filesPort
          .releaseBlob(existingFile.blobId)
          .catch(() => undefined);
      }
    }

    await deps.prisma.pageFile.updateMany({
      where: { id: existingFile.id, spaceId: projectId },
      data: {
        storageKey: pinnedStorageKey,
        hash: pinnedHash || existingFile.hash,
        sizeBytes: pinnedSizeBytes,
        blobId: targetBlobId,
        lastKnownPath: relPath,
        deletedAt: null,
        rev: (existingFile.rev ?? 0) + 1,
      },
    });
    return existingFile.id;
  }

  if (deps.prisma.pageFile.create) {
    const canonicalPageId = await ensureCanonicalPageId(
      deps.prisma,
      projectId,
      targetPageId,
    );
    const newFileId =
      fileVo.fileId && isUuid(fileVo.fileId)
        ? fileVo.fileId
        : crypto.randomUUID();

    if (
      pinnedSizeBytes > 0 &&
      typeof deps.filesPort?.reserveQuota === 'function'
    ) {
      await deps.filesPort
        .reserveQuota(projectId, BigInt(pinnedSizeBytes))
        .catch(() => undefined);
    }
    if (targetBlobId && typeof deps.filesPort?.acquireBlob === 'function') {
      await deps.filesPort.acquireBlob(targetBlobId).catch(() => null);
    }

    await deps.prisma.pageFile.create({
      data: {
        id: newFileId,
        spaceId: projectId,
        pageId: canonicalPageId,
        blobId: targetBlobId,
        lastKnownPath: relPath,
        mimeType: inferMimeFromPath(filePath),
        sizeBytes: pinnedSizeBytes,
        hash: pinnedHash,
        storageKey: pinnedStorageKey,
        bucketName: 'manuscript-files',
        deletedAt: null,
      },
    });
    return newFileId;
  }

  return fileVo.fileId ?? null;
}

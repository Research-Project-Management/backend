/**
 * history/history-blob-writer.helper.ts
 * Content-addressable HistoryBlob deduplication and CAS ref-count acquisition
 * used by HistoryRepository.saveSnapshot.
 */

import { isUUID } from 'class-validator';
import { PrismaService } from '@/core';
import { type IFilesPort } from '@/modules/files/types/files.type';
import { Snapshot } from './domain/snapshot';
import {
  computeHistoryContentHash,
  resolveCasFileBlobId,
} from './history.mapper';

export interface PreparedSnapshotPersistence {
  totalBytes: number;
  fileRows: Array<{
    pathname: string;
    kind: string;
    isRoot: boolean;
    entityId: string | null;
    contentHash: string;
  }>;
}

export async function prepareAndPersistSnapshotBlobs(
  prisma: PrismaService,
  filesPort: IFilesPort | undefined,
  snapshot: Snapshot,
): Promise<PreparedSnapshotPersistence> {
  const blobMap = new Map<
    string,
    {
      contentHash: string;
      content: string | null;
      sizeBytes: number;
      inStorage: boolean;
      storageKey: string | null;
      blobId: string | null;
    }
  >();
  const fileRows: PreparedSnapshotPersistence['fileRows'] = [];
  let totalBytes = 0;

  const fallbackFileMap = new Map<
    string,
    {
      storageKey: string | null;
      hash: string | null;
      blobId: string | null;
      sizeBytes: number;
    }
  >();
  const missingFileIds: string[] = [];
  for (const vo of snapshot.files.values()) {
    if (
      vo.type !== 'doc' &&
      (!vo.storageKey || !vo.hash || !vo.blobId) &&
      vo.fileId &&
      isUUID(vo.fileId)
    ) {
      missingFileIds.push(vo.fileId);
    }
  }
  if (missingFileIds.length > 0 && prisma.pageFile?.findMany) {
    const batchRows = await Promise.resolve(
      prisma.pageFile.findMany({
        where: { id: { in: Array.from(new Set(missingFileIds)) } },
        select: {
          id: true,
          storageKey: true,
          hash: true,
          blobId: true,
          sizeBytes: true,
        },
      }),
    ).catch(() => []);
    for (const pf of batchRows || []) {
      fallbackFileMap.set(pf.id, pf);
    }
  }

  for (const [pathname, vo] of snapshot.files.entries()) {
    const isDoc = vo.type === 'doc';
    const content = isDoc ? (vo.lines ?? []).join('\n') : null;

    let resolvedStorageKey = !isDoc ? (vo.storageKey ?? null) : null;
    let resolvedBlobId = !isDoc ? (vo.blobId ?? null) : null;
    let fallbackFileHash = '';
    let fallbackSizeBytes: number | undefined;

    if (
      !isDoc &&
      (!resolvedStorageKey || !vo.hash || !resolvedBlobId) &&
      vo.fileId &&
      isUUID(vo.fileId)
    ) {
      const pageFile =
        fallbackFileMap.get(vo.fileId) ??
        (prisma.pageFile?.findUnique
          ? await Promise.resolve(
              prisma.pageFile.findUnique({
                where: { id: vo.fileId },
                select: {
                  storageKey: true,
                  hash: true,
                  blobId: true,
                  sizeBytes: true,
                },
              }),
            ).catch(() => null)
          : null);
      if (pageFile) {
        resolvedStorageKey = resolvedStorageKey ?? pageFile.storageKey ?? null;
        resolvedBlobId = resolvedBlobId ?? pageFile.blobId ?? null;
        fallbackFileHash = pageFile.hash ?? '';
        fallbackSizeBytes = pageFile.sizeBytes;
      }
    }

    const sizeBytes = isDoc
      ? Buffer.byteLength(content ?? '', 'utf8')
      : (vo.sizeBytes || fallbackSizeBytes || 0);
    totalBytes += sizeBytes;

    const candidateHash = (vo.hash || fallbackFileHash || '')
      .trim()
      .toLowerCase();
    const rawHash = isDoc
      ? /^[0-9a-f]{64}$/.test(candidateHash)
        ? candidateHash
        : computeHistoryContentHash(content ?? '')
      : /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(candidateHash)
        ? candidateHash
        : computeHistoryContentHash(
            `${pathname}:${vo.fileId ?? ''}:${resolvedStorageKey ?? ''}:${sizeBytes}`,
          );

    const existingEntry = blobMap.get(rawHash);
    if (!existingEntry) {
      blobMap.set(rawHash, {
        contentHash: rawHash,
        content,
        sizeBytes,
        inStorage: !isDoc,
        storageKey: resolvedStorageKey,
        blobId: resolvedBlobId,
      });
    } else if (!isDoc && !existingEntry.storageKey && resolvedStorageKey) {
      existingEntry.storageKey = resolvedStorageKey;
      existingEntry.blobId = existingEntry.blobId ?? resolvedBlobId;
    }

    const rawEntityId = isDoc ? vo.docId : vo.fileId;
    fileRows.push({
      pathname,
      kind: isDoc ? 'doc' : 'file',
      isRoot: Boolean(vo.isRootDoc),
      entityId: rawEntityId && isUUID(rawEntityId) ? rawEntityId : null,
      contentHash: rawHash,
    });
  }

  const docBlobs: Array<{
    contentHash: string;
    content: string | null;
    sizeBytes: number;
    inStorage: boolean;
    storageKey: string | null;
  }> = [];
  const binaryBlobs: Array<{
    contentHash: string;
    content: string | null;
    sizeBytes: number;
    inStorage: boolean;
    storageKey: string | null;
    blobId: string | null;
  }> = [];

  for (const b of blobMap.values()) {
    if (b.inStorage) {
      binaryBlobs.push(b);
    } else {
      docBlobs.push({
        contentHash: b.contentHash,
        content: b.content,
        sizeBytes: b.sizeBytes,
        inStorage: false,
        storageKey: null,
      });
    }
  }

  if (docBlobs.length > 0 && prisma.historyBlob?.createMany) {
    await prisma.historyBlob.createMany({
      data: docBlobs,
      skipDuplicates: true,
    });
  }

  if (binaryBlobs.length > 0 && prisma.historyBlob) {
    const binaryHashes = binaryBlobs.map((b) => b.contentHash);
    const existingRows = prisma.historyBlob.findMany
      ? await Promise.resolve(
          prisma.historyBlob.findMany({
            where: { contentHash: { in: binaryHashes } },
            select: { contentHash: true, storageKey: true },
          }),
        ).catch(() => [])
      : [];
    const existingMap = new Map<string, string | null>();
    for (const r of existingRows || []) {
      existingMap.set((r.contentHash || '').trim(), r.storageKey ?? null);
    }

    for (const b of binaryBlobs) {
      const hasExisting = existingMap.has(b.contentHash);
      const prevStorageKey = existingMap.get(b.contentHash) ?? null;

      if (hasExisting) {
        if (
          !prevStorageKey &&
          b.storageKey &&
          prisma.historyBlob.updateMany
        ) {
          const updated = await Promise.resolve(
            prisma.historyBlob.updateMany({
              where: { contentHash: b.contentHash, storageKey: null },
              data: { storageKey: b.storageKey, inStorage: true },
            }),
          ).catch(() => ({ count: 0 }));
          if (updated.count > 0 && typeof filesPort?.acquireBlob === 'function') {
            const targetBlobId = await resolveCasFileBlobId(prisma, filesPort, {
              blobId: b.blobId,
              storageKey: b.storageKey,
              contentHash: b.contentHash,
            });
            if (targetBlobId) {
              await filesPort.acquireBlob(targetBlobId).catch(() => null);
            }
          }
        }
        continue;
      }

      const createPayload = {
        contentHash: b.contentHash,
        content: null,
        sizeBytes: b.sizeBytes,
        inStorage: true,
        storageKey: b.storageKey,
      };

      let insertedNew = false;
      if (typeof prisma.historyBlob.create === 'function') {
        try {
          await prisma.historyBlob.create({ data: createPayload });
          insertedNew = true;
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code;
          if (code !== 'P2002') throw err;
        }
      } else if (typeof prisma.historyBlob.createMany === 'function') {
        const res = await prisma.historyBlob.createMany({
          data: [createPayload],
          skipDuplicates: true,
        });
        insertedNew = (res?.count ?? 1) > 0;
      }

      if (
        insertedNew &&
        b.storageKey &&
        typeof filesPort?.acquireBlob === 'function'
      ) {
        const targetBlobId = await resolveCasFileBlobId(prisma, filesPort, {
          blobId: b.blobId,
          storageKey: b.storageKey,
          contentHash: b.contentHash,
        });
        if (targetBlobId) {
          await filesPort.acquireBlob(targetBlobId).catch(() => null);
        }
      }
    }
  }

  return { totalBytes, fileRows };
}

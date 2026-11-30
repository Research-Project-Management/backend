/**
 * history/history-maintenance.helper.ts
 * Paginated multi-tenant snapshot deduplication, daily compaction, and orphan CAS blob GC.
 */

import { PrismaService } from '@/core';
import { type IFilesPort } from '@/modules/files/types/files.type';
import { resolveCasFileBlobId } from './history.mapper';

export const DEDUP_SPACE_BATCH_SIZE = 100;
const DELETE_SNAPSHOT_ID_CHUNK_SIZE = 500;

async function deleteSnapshotIdsChunked(
  prisma: PrismaService,
  idsToDelete: string[],
): Promise<number> {
  if (idsToDelete.length === 0) return 0;
  let totalDeleted = 0;
  for (
    let offset = 0;
    offset < idsToDelete.length;
    offset += DELETE_SNAPSHOT_ID_CHUNK_SIZE
  ) {
    const chunk = idsToDelete.slice(offset, offset + DELETE_SNAPSHOT_ID_CHUNK_SIZE);
    const deleted = await prisma.pageSnapshot.deleteMany({
      where: { id: { in: chunk } },
    });
    totalDeleted += deleted.count;
  }
  return totalDeleted;
}

async function deduplicateSnapshotsForWhere(
  prisma: PrismaService,
  where: { spaceId: string } | { spaceId: { in: string[] } },
): Promise<number> {
  const snapshots = await prisma.pageSnapshot.findMany({
    where,
    orderBy: [{ spaceId: 'asc' }, { pageId: 'asc' }, { version: 'asc' }],
    select: {
      id: true,
      spaceId: true,
      pageId: true,
      isAutomatic: true,
      labels: { select: { id: true } },
      files: {
        select: {
          pathname: true,
          kind: true,
          contentHash: true,
        },
      },
    },
  });

  const prevFingerprintByScope = new Map<string, string>();
  const idsToDelete: string[] = [];

  for (const snap of snapshots) {
    const scopeKey = `${snap.spaceId}:${snap.pageId ?? '*'}`;
    const fingerprint = (snap.files ?? [])
      .map(
        (f) =>
          `${f.pathname}|${f.kind}|${(f.contentHash || '').trim().toLowerCase()}`,
      )
      .sort()
      .join('\n');

    const prevFingerprint = prevFingerprintByScope.get(scopeKey);
    const isDuplicateAuto =
      prevFingerprint !== undefined &&
      prevFingerprint === fingerprint &&
      snap.isAutomatic &&
      (!snap.labels || snap.labels.length === 0);

    if (isDuplicateAuto) {
      idsToDelete.push(snap.id);
    } else {
      prevFingerprintByScope.set(scopeKey, fingerprint);
    }
  }

  return deleteSnapshotIdsChunked(prisma, idsToDelete);
}

export async function deduplicateIdenticalAutoSnapshotsPaginated(
  prisma: PrismaService,
  spaceId?: string,
): Promise<number> {
  if (spaceId) {
    return deduplicateSnapshotsForWhere(prisma, { spaceId });
  }

  let cursorSpaceId: string | undefined;
  let totalDeleted = 0;

  while (true) {
    const spaceRows = await prisma.pageSnapshot.findMany({
      where: cursorSpaceId ? { spaceId: { gt: cursorSpaceId } } : {},
      distinct: ['spaceId'],
      orderBy: { spaceId: 'asc' },
      take: DEDUP_SPACE_BATCH_SIZE,
      select: { spaceId: true },
    });

    if (!spaceRows || spaceRows.length === 0) break;

    const batchSpaceIds = Array.from(
      new Set(spaceRows.map((row) => row.spaceId).filter(Boolean)),
    ).sort();
    if (batchSpaceIds.length === 0) break;

    const nextCursor = batchSpaceIds[batchSpaceIds.length - 1];
    if (cursorSpaceId !== undefined && nextCursor <= cursorSpaceId) {
      break;
    }
    cursorSpaceId = nextCursor;

    totalDeleted += await deduplicateSnapshotsForWhere(prisma, {
      spaceId: { in: batchSpaceIds },
    });

    if (spaceRows.length < DEDUP_SPACE_BATCH_SIZE) break;
  }

  return totalDeleted;
}

export async function compactAutoSnapshotsByDay(
  prisma: PrismaService,
  spaceId?: string,
  olderThanDays = 30,
): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);

  const runForWhere = async (
    extraWhere: Record<string, unknown>,
  ): Promise<number> => {
    const candidates = await prisma.pageSnapshot.findMany({
      where: {
        ...extraWhere,
        isAutomatic: true,
        createdAt: { lt: cutoff },
        labels: { none: {} },
      },
      select: { id: true, spaceId: true, pageId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });

    const keptBuckets = new Set<string>();
    const idsToDelete: string[] = [];

    for (const snap of candidates) {
      const dayKey = snap.createdAt.toISOString().slice(0, 10);
      const bucket = `${snap.spaceId}:${snap.pageId ?? '*'}:${dayKey}`;
      if (keptBuckets.has(bucket)) {
        idsToDelete.push(snap.id);
      } else {
        keptBuckets.add(bucket);
      }
    }

    return deleteSnapshotIdsChunked(prisma, idsToDelete);
  };

  if (spaceId) {
    return runForWhere({ spaceId });
  }

  let cursorSpaceId: string | undefined;
  let totalDeleted = 0;

  while (true) {
    const spaceRows = await prisma.pageSnapshot.findMany({
      where: cursorSpaceId
        ? {
            spaceId: { gt: cursorSpaceId },
            isAutomatic: true,
            createdAt: { lt: cutoff },
          }
        : { isAutomatic: true, createdAt: { lt: cutoff } },
      distinct: ['spaceId'],
      orderBy: { spaceId: 'asc' },
      take: DEDUP_SPACE_BATCH_SIZE,
      select: { spaceId: true },
    });
    if (!spaceRows || spaceRows.length === 0) break;

    const batchSpaceIds = Array.from(
      new Set(spaceRows.map((row) => row.spaceId).filter(Boolean)),
    ).sort();
    if (batchSpaceIds.length === 0) break;

    const nextCursor = batchSpaceIds[batchSpaceIds.length - 1];
    if (cursorSpaceId !== undefined && nextCursor <= cursorSpaceId) break;
    cursorSpaceId = nextCursor;

    totalDeleted += await runForWhere({ spaceId: { in: batchSpaceIds } });
    if (spaceRows.length < DEDUP_SPACE_BATCH_SIZE) break;
  }

  return totalDeleted;
}

export async function gcOrphanHistoryBlobs(
  prisma: PrismaService,
  filesPort?: IFilesPort,
): Promise<number> {
  let deletedBinaryCount = 0;

  if (prisma.historyBlob?.findMany) {
    const orphanBinaryBlobs = await Promise.resolve(
      prisma.historyBlob.findMany({
        where: {
          snapshotFiles: { none: {} },
          inStorage: true,
          storageKey: { not: null },
        },
        select: {
          contentHash: true,
          storageKey: true,
        },
      }),
    ).catch(() => []);

    for (const orphan of orphanBinaryBlobs || []) {
      const delRes = await prisma.historyBlob.deleteMany({
        where: {
          contentHash: orphan.contentHash,
          snapshotFiles: { none: {} },
        },
      });
      if (delRes.count > 0) {
        deletedBinaryCount += delRes.count;
        if (
          orphan.storageKey &&
          typeof filesPort?.releaseBlob === 'function'
        ) {
          const targetBlobId = await resolveCasFileBlobId(prisma, filesPort, {
            storageKey: orphan.storageKey,
            contentHash: orphan.contentHash,
          });
          if (targetBlobId) {
            await filesPort.releaseBlob(targetBlobId).catch(() => undefined);
          }
        }
      }
    }
  }

  const result = await prisma.historyBlob.deleteMany({
    where: {
      snapshotFiles: { none: {} },
    },
  });
  return deletedBinaryCount + result.count;
}

import type { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import * as Y from 'yjs';
import type { PrismaService, RedisCacheService } from '@/core';
import type { DocstoreService } from '@/modules/pages/docstore/docstore.service';
import { PAGES_ROOMS } from '../config';
import { saveBinaryToRedisHelper } from './cluster';
import {
  type YjsSizeTrackedSession,
  lineColToOffset,
  resolveDocRelativeRange,
} from './util';

export const DEFAULT_COLD_COMPACTION_BYTES = 2 * 1024 * 1024; // 2 MiB

function countDocStoreStructs(doc: Y.Doc): number {
  let count = 0;
  for (const list of doc.store.clients.values()) {
    count += list.length;
  }
  return count;
}

async function migrateOpenReviewAnchorsToCompactedDoc(
  prisma: PrismaService | undefined,
  oldDoc: Y.Doc,
  oldYText: Y.Text,
  compactedText: Y.Text,
  flushedText: string,
  docId: string,
): Promise<boolean> {
  if (!prisma) return true;
  try {
    const [pendingChanges, openComments] = await Promise.all([
      prisma.docChange?.findMany
        ? prisma.docChange.findMany({
            where: { docId, status: 'pending', anchorStart: { not: null } },
            select: { id: true, anchorStart: true, anchorEnd: true },
          })
        : Promise.resolve([]),
      prisma.docComment?.findMany
        ? prisma.docComment.findMany({
            where: {
              docId,
              isResolved: false,
              deletedAt: null,
              anchorStart: { not: null },
            },
            select: { id: true, anchorStart: true, anchorEnd: true },
          })
        : Promise.resolve([]),
    ]);

    const encodeAt = (line: number, col: number): Uint8Array<ArrayBuffer> => {
      const offset = lineColToOffset(flushedText, line, col);
      const rel = Y.createRelativePositionFromTypeIndex(compactedText, offset);
      const encoded = Y.encodeRelativePosition(rel);
      const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
      copy.set(encoded);
      return copy;
    };

    const pendingOps: Array<
      | ReturnType<typeof prisma.docChange.update>
      | ReturnType<typeof prisma.docComment.update>
    > = [];

    for (const ch of pendingChanges) {
      if (!ch.anchorStart) continue;
      const range = resolveDocRelativeRange(
        oldDoc,
        oldYText,
        ch.anchorStart,
        ch.anchorEnd,
        flushedText,
      );
      if (!range) return false;
      pendingOps.push(
        prisma.docChange.update({
          where: { id: ch.id },
          data: {
            anchorStart: encodeAt(range.startLine, range.startCol),
            anchorEnd: ch.anchorEnd
              ? encodeAt(range.endLine, range.endCol)
              : null,
          },
        }),
      );
    }

    for (const cm of openComments) {
      if (!cm.anchorStart) continue;
      const range = resolveDocRelativeRange(
        oldDoc,
        oldYText,
        cm.anchorStart,
        cm.anchorEnd,
        flushedText,
      );
      if (!range) return false;
      pendingOps.push(
        prisma.docComment.update({
          where: { id: cm.id },
          data: {
            anchorStart: encodeAt(range.startLine, range.startCol),
            anchorEnd: cm.anchorEnd
              ? encodeAt(range.endLine, range.endCol)
              : null,
          },
        }),
      );
    }

    if (pendingOps.length > 0) {
      await prisma.$transaction(pendingOps);
    }
    return true;
  } catch (_err: unknown) {
    // Skip compaction when DB anchor migration cannot complete cleanly
    return false;
  }
}

export interface ColdCompactionDeps {
  readonly redis?: RedisCacheService;
  readonly prisma?: PrismaService;
  readonly docstoreService?: DocstoreService;
  readonly server: Server | null;
  readonly logger: Logger;
  readonly redisSnapshotTtlSeconds: number;
  readonly compactionThresholdBytes?: number;
}

export async function compactColdDocSnapshotIfNeeded(
  deps: ColdCompactionDeps,
  spaceId: string,
  docId: string,
  session: YjsSizeTrackedSession,
  thresholdOverrideBytes?: number,
): Promise<void> {
  if (!deps.redis || !deps.redis.isReady()) return;
  if (session.firstUnflushedAt !== undefined) return;
  const roomSize =
    deps.server?.sockets?.adapter?.rooms?.get(PAGES_ROOMS.doc(spaceId, docId))
      ?.size ?? 0;
  if (roomSize > 0) return;

  const threshold =
    thresholdOverrideBytes ??
    deps.compactionThresholdBytes ??
    DEFAULT_COLD_COMPACTION_BYTES;
  const structCount = countDocStoreStructs(session.doc);
  if (structCount < 1_000 && (session.baselineBinaryBytes ?? 0) < threshold) {
    return;
  }

  const v1EncodedBytes = Y.encodeStateAsUpdate(session.doc).byteLength;
  const currentBinaryBytes = Math.max(
    v1EncodedBytes,
    session.baselineBinaryBytes ?? 0,
  );
  if (currentBinaryBytes < threshold) return;

  const flushedText = session.yText.toString();
  if (deps.docstoreService && flushedText !== (session.lastFlushedText ?? '')) {
    return;
  }

  const compactedDoc = new Y.Doc();
  try {
    const compactedText = compactedDoc.getText('latex');
    if (flushedText.length > 0) {
      compactedDoc.transact(() => {
        compactedText.insert(0, flushedText);
      }, 'cold-compaction');
    }
    const anchorsMigrated = await migrateOpenReviewAnchorsToCompactedDoc(
      deps.prisma,
      session.doc,
      session.yText,
      compactedText,
      flushedText,
      docId,
    );
    if (!anchorsMigrated) return;

    const compactedBytes = await saveBinaryToRedisHelper(
      deps.redis,
      spaceId,
      docId,
      compactedDoc,
      session.lastFlushedRev,
      deps.redisSnapshotTtlSeconds,
    );
    deps.logger.log(
      `Compacted cold zero-client Y.Doc snapshot for ${spaceId}:${docId} (${currentBinaryBytes} -> ${compactedBytes} bytes, structs=${structCount})`,
    );
  } finally {
    compactedDoc.destroy();
  }
}

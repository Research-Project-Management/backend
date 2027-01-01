import { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { PrismaService, RedisCacheService, RedisPubSubService } from '@/core';
import { DocstoreService } from '@/modules/pages/docstore/docstore.service';
import { DocNotFoundError } from '@/modules/pages/docstore/domain/doc.errors';
import { LineArray } from '@/modules/pages/docstore/domain/line-array';
import { PAGES_EVENTS, PAGES_REDIS_KEYS, PAGES_ROOMS } from '../config';
import { mergeThreeWayText } from './merge';
import { type YjsClusterRelayCommand, yjsDocKey } from '../types';
import {
  acquireFlushLockHelper,
  applyRedisSnapshotHelper,
  deleteRedisSnapshotHelper,
  publishClusterRelayHelper,
  releaseFlushLockHelper,
  removeActiveDocSessionHelper,
  saveBinaryToRedisHelper,
} from './cluster';
import {
  DEFAULT_COLD_COMPACTION_BYTES,
  compactColdDocSnapshotIfNeeded,
} from './compaction';
import { type YjsSizeTrackedSession, applyTextEditsAndCapture } from './util';

export { DEFAULT_COLD_COMPACTION_BYTES };

const formatErr = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

const hasErrorName = (err: unknown, targetName: string): boolean =>
  err !== null &&
  typeof err === 'object' &&
  'name' in err &&
  err.name === targetName;

export interface YjsPersistenceContext {
  readonly instanceId: string;
  readonly logger: Logger;
  readonly redis?: RedisCacheService;
  readonly pubSub?: RedisPubSubService;
  readonly docstoreService?: DocstoreService;
  readonly prisma?: PrismaService;
  readonly server: Server | null;
  readonly activeDocs: Map<string, YjsSizeTrackedSession>;
  readonly spaceDocKeys: Map<string, Set<string>>;
  readonly inFlightFlushes: Map<string, Promise<void>>;
  readonly flushDebounceMs: number;
  readonly flushRetryDelayMs: number;
  readonly flushLockTtlMs: number;
  readonly redisSnapshotTtlSeconds: number;
  readonly compactionThresholdBytes?: number;
  readonly flushDoc: (spaceId: string, docId: string) => Promise<void>;
  readonly evictDoc: (
    spaceId: string,
    docId: string,
    options?: { skipFlush?: boolean; compactionThresholdBytes?: number },
  ) => Promise<void>;
  readonly onDocUpdated: (
    spaceId: string,
    docId: string,
    session: YjsSizeTrackedSession,
  ) => void;
}

export async function hydrateOrInitYDocSessionHelper(
  ctx: YjsPersistenceContext,
  spaceId: string,
  docId: string,
): Promise<YjsSizeTrackedSession> {
  const key = yjsDocKey(spaceId, docId);
  const doc = new Y.Doc();
  const yText = doc.getText('latex');

  let loadedFromRedis = false;
  let initialBaselineBytes = 0;
  let baselineDocRecord: {
    lines?: string[];
    rev?: number;
    version?: number;
  } | null = null;
  if (ctx.redis && ctx.redis.isReady()) {
    try {
      const rawBuffer = await ctx.redis.getBuffer(
        PAGES_REDIS_KEYS.yjsBinary(spaceId, docId),
      );
      if (rawBuffer && rawBuffer.length > 0) {
        let redisIsStale = false;
        if (typeof ctx.docstoreService?.getDoc === 'function') {
          const meta =
            typeof ctx.redis.get === 'function'
              ? await ctx.redis
                  .get<{ rev?: number }>(
                    PAGES_REDIS_KEYS.yjsMeta(spaceId, docId),
                  )
                  .catch(() => null)
              : null;
          baselineDocRecord = await ctx.docstoreService.getDoc(spaceId, docId);
          if (
            !meta ||
            typeof meta.rev !== 'number' ||
            meta.rev < 0 ||
            (baselineDocRecord?.rev !== undefined &&
              baselineDocRecord.rev > meta.rev)
          ) {
            redisIsStale = true;
            ctx.logger.warn(
              `Discarding stale/unversioned Redis Y.Doc snapshot for ${key} (redis rev=${meta?.rev ?? 'none'} < docstore rev=${baselineDocRecord?.rev ?? 'unknown'})`,
            );
            await deleteRedisSnapshotHelper(
              ctx.redis,
              ctx.logger,
              spaceId,
              docId,
            );
          }
        }

        if (!redisIsStale) {
          applyRedisSnapshotHelper(doc, rawBuffer, 'redis-init');
          loadedFromRedis = true;
          initialBaselineBytes = rawBuffer.byteLength;
        }
      }
    } catch (err: unknown) {
      if (
        err instanceof DocNotFoundError ||
        hasErrorName(err, 'DocNotFoundError')
      ) {
        await deleteRedisSnapshotHelper(ctx.redis, ctx.logger, spaceId, docId);
        throw err;
      }
      ctx.logger.warn(`Failed to read Y.Doc from Redis: ${formatErr(err)}`);
    }
  }

  if (!loadedFromRedis && ctx.docstoreService) {
    let rawText: string | null = null;
    if (baselineDocRecord && Array.isArray(baselineDocRecord.lines)) {
      rawText = baselineDocRecord.lines.join('\n');
    } else if (typeof ctx.docstoreService.getDoc === 'function') {
      const res = await ctx.docstoreService.getDoc(spaceId, docId);
      baselineDocRecord = res;
      rawText = Array.isArray(res?.lines) ? res.lines.join('\n') : '';
    }
    if (rawText && rawText.length > 0) {
      doc.transact(() => {
        yText.insert(0, rawText);
      }, 'docstore-init');
      initialBaselineBytes = Buffer.byteLength(rawText, 'utf8');
    }
  }

  const session: YjsSizeTrackedSession = {
    doc,
    yText,
    spaceId: spaceId,
    docId,
    lastActiveAt: Date.now(),
    lastFlushedText: yText.toJSON(),
    baselineBinaryBytes: initialBaselineBytes,
    approxEncodedBytes: 0,
    ...(baselineDocRecord?.rev !== undefined
      ? { lastFlushedRev: baselineDocRecord.rev }
      : {}),
    ...(baselineDocRecord?.version !== undefined
      ? { currentVersion: baselineDocRecord.version }
      : {}),
  };

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (
      origin === 'redis-init' ||
      origin === 'docstore-init' ||
      origin === 'cluster-relay'
    ) {
      return;
    }
    if (origin === 'rest-api') {
      session.lastActiveAt = Date.now();
      session.lastFlushedText = session.yText.toJSON();
      return;
    }
    if (update && update.byteLength > 0) {
      publishClusterRelayHelper(
        ctx.redis,
        ctx.logger,
        ctx.instanceId,
        {
          type: 'yjs-update',
          spaceId: spaceId,
          docId,
          updateBase64: Buffer.from(update).toString('base64'),
        },
        ctx.pubSub,
      );
    }
    ctx.onDocUpdated(spaceId, docId, session);
  });

  ctx.activeDocs.set(key, session);
  let projSet = ctx.spaceDocKeys.get(spaceId);
  if (!projSet) {
    projSet = new Set();
    ctx.spaceDocKeys.set(spaceId, projSet);
  }
  projSet.add(key);
  return session;
}

export async function executeFlushDocHelper(
  ctx: YjsPersistenceContext,
  spaceId: string,
  docId: string,
  key: string,
  session: YjsSizeTrackedSession,
): Promise<void> {
  if (session.flushTimeout) {
    clearTimeout(session.flushTimeout);
    session.flushTimeout = undefined;
  }
  const flushedTimestamp = session.firstUnflushedAt;
  const flushedText = session.yText.toJSON();

  const hasLock = await acquireFlushLockHelper(
    ctx.redis,
    ctx.instanceId,
    spaceId,
    docId,
    ctx.flushLockTtlMs,
  );
  if (!hasLock) {
    if (!session.flushTimeout) {
      session.flushTimeout = setTimeout(
        () => void ctx.flushDoc(spaceId, docId),
        ctx.flushDebounceMs,
      );
      session.flushTimeout.unref?.();
    }
    return;
  }

  try {
    const tasks: Promise<unknown>[] = [];
    let expectedSettledText = flushedText;
    let docWasDeleted = false;

    if (ctx.docstoreService) {
      const lines = LineArray.textToLines(flushedText);
      if (
        session.currentVersion === undefined ||
        session.lastFlushedRev === undefined
      ) {
        const currentDoc = await ctx.docstoreService
          .getDoc(spaceId, docId)
          .catch(() => null);
        session.currentVersion = currentDoc?.version ?? 0;
        session.lastFlushedRev = currentDoc?.rev;
      }
      const nextVersion = (session.currentVersion ?? 0) + 1;

      tasks.push(
        ctx.docstoreService
          .updateDoc(spaceId, docId, {
            lines,
            version: nextVersion,
            expectedRev: session.lastFlushedRev,
          })
          .then((res) => {
            session.currentVersion = res.doc?.version ?? nextVersion;
            session.lastFlushedRev = res.rev ?? res.doc?.rev;
            session.lastFlushedText = flushedText;
            session.approxEncodedBytes = 0;
          })
          .catch(async (err: unknown) => {
            if (
              err instanceof DocNotFoundError ||
              hasErrorName(err, 'DocNotFoundError')
            ) {
              docWasDeleted = true;
              throw err;
            }
            if (!hasErrorName(err, 'DocModifiedError')) throw err;

            const fresh = await ctx.docstoreService
              ?.getDoc(spaceId, docId)
              .catch(() => null);
            if (!fresh || fresh.deleted) {
              docWasDeleted = true;
              throw err;
            }
            const freshText = Array.isArray(fresh.lines)
              ? fresh.lines.join('\n')
              : '';
            const currentText = session.yText.toJSON();
            const reconciledText = mergeThreeWayText(
              session.lastFlushedText ?? '',
              freshText,
              currentText,
            );

            session.lastFlushedRev = fresh.rev;
            session.currentVersion = fresh.version;
            session.lastFlushedText = freshText;
            session.approxEncodedBytes = 0;

            if (reconciledText !== currentText) {
              const captured = applyTextEditsAndCapture(
                session.doc,
                session.yText,
                currentText,
                reconciledText,
                'rest-api',
              );
              if (captured && captured.byteLength > 0) {
                publishClusterRelayHelper(
                  ctx.redis,
                  ctx.logger,
                  ctx.instanceId,
                  {
                    type: 'yjs-update',
                    spaceId: spaceId,
                    docId,
                    updateBase64: Buffer.from(captured).toString('base64'),
                  },
                  ctx.pubSub,
                );
                if (ctx.server) {
                  const enc = encoding.createEncoder();
                  syncProtocol.writeUpdate(enc, captured);
                  ctx.server
                    .to(PAGES_ROOMS.doc(spaceId, docId))
                    .emit(PAGES_EVENTS.YJS_SYNC_UPDATE, {
                      spaceId: spaceId,
                      docId,
                      data: Buffer.from(encoding.toUint8Array(enc)),
                    });
                }
              }
            }

            if (reconciledText === freshText) {
              expectedSettledText = reconciledText;
              return;
            }

            const rebasedRes = await ctx.docstoreService!.updateDoc(
              spaceId,
              docId,
              {
                lines: LineArray.textToLines(reconciledText),
                version: (fresh.version ?? 0) + 1,
                expectedRev: fresh.rev,
              },
            );
            session.currentVersion =
              rebasedRes.doc?.version ?? (fresh.version ?? 0) + 1;
            session.lastFlushedRev = rebasedRes.rev ?? rebasedRes.doc?.rev;
            session.lastFlushedText = reconciledText;
            expectedSettledText = reconciledText;
          }),
      );
    }

    await Promise.all(tasks);

    if (docWasDeleted) {
      await ctx
        .evictDoc(spaceId, docId, { skipFlush: true })
        .catch(() => undefined);
      return;
    }

    if (ctx.redis && ctx.redis.isReady()) {
      const snapshotBytes = await saveBinaryToRedisHelper(
        ctx.redis,
        spaceId,
        docId,
        session.doc,
        session.lastFlushedRev,
        ctx.redisSnapshotTtlSeconds,
      );
      if (snapshotBytes > 0) {
        session.baselineBinaryBytes = snapshotBytes;
        session.approxEncodedBytes = 0;
      }
    } else if ((session.approxEncodedBytes ?? 0) > 65_536) {
      session.baselineBinaryBytes = Y.encodeStateAsUpdateV2(
        session.doc,
      ).byteLength;
      session.approxEncodedBytes = 0;
    }

    if (ctx.server) {
      ctx.server
        .to(PAGES_ROOMS.doc(spaceId, docId))
        .emit(PAGES_EVENTS.DOC_PERSISTED, {
          spaceId: spaceId,
          docId,
          rev: session.lastFlushedRev,
          version: session.currentVersion,
          savedAt: new Date().toISOString(),
        });
    }

    if (session.yText.toJSON() === expectedSettledText) {
      session.firstUnflushedAt = undefined;
    } else {
      session.firstUnflushedAt = session.firstUnflushedAt ?? Date.now();
      if (!session.flushTimeout) {
        session.flushTimeout = setTimeout(
          () => void ctx.flushDoc(spaceId, docId),
          ctx.flushDebounceMs,
        );
        session.flushTimeout.unref?.();
      }
    }
  } catch (err: unknown) {
    if (
      err instanceof DocNotFoundError ||
      hasErrorName(err, 'DocNotFoundError')
    ) {
      await deleteRedisSnapshotHelper(
        ctx.redis,
        ctx.logger,
        spaceId,
        docId,
      ).catch(() => undefined);
      removeActiveDocSessionHelper(
        ctx.activeDocs,
        ctx.spaceDocKeys,
        spaceId,
        key,
        session,
      );
      return;
    }
    const isOccConflict = hasErrorName(err, 'DocModifiedError');
    session.firstUnflushedAt = flushedTimestamp ?? Date.now();
    session.currentVersion = undefined;
    ctx.logger.error(
      `Y.Doc flush failed (spaceId=${spaceId}, docId=${docId}, reason=${isOccConflict ? 'occ_conflict' : 'db_write_failure'}, expectedRev=${session.lastFlushedRev ?? 'none'}): ${formatErr(err)}`,
      err instanceof Error ? err.stack : undefined,
    );
    if (!session.flushTimeout) {
      session.flushTimeout = setTimeout(
        () => void ctx.flushDoc(spaceId, docId),
        ctx.flushRetryDelayMs,
      );
      session.flushTimeout.unref?.();
    }
  } finally {
    await releaseFlushLockHelper(ctx.redis, ctx.instanceId, spaceId, docId);
  }
}

export async function evictDocHelper(
  ctx: YjsPersistenceContext,
  spaceId: string,
  docId: string,
  options?: { skipFlush?: boolean; compactionThresholdBytes?: number },
): Promise<void> {
  const key = yjsDocKey(spaceId, docId);
  const inFlight = ctx.inFlightFlushes.get(key);
  if (inFlight) {
    await inFlight.catch(() => undefined);
  }

  const session = ctx.activeDocs.get(key);
  if (!session) {
    if (options?.skipFlush) {
      await deleteRedisSnapshotHelper(ctx.redis, ctx.logger, spaceId, docId);
    }
    return;
  }

  if (options?.skipFlush) {
    await deleteRedisSnapshotHelper(ctx.redis, ctx.logger, spaceId, docId);
    const payload: YjsClusterRelayCommand = {
      type: 'evict',
      spaceId: spaceId,
      docId,
    };
    publishClusterRelayHelper(
      ctx.redis,
      ctx.logger,
      ctx.instanceId,
      payload,
      ctx.pubSub,
    );
  } else {
    try {
      await ctx.flushDoc(spaceId, docId);
    } catch (err: unknown) {
      ctx.logger.warn(
        `Flush failed during Y.Doc eviction (spaceId=${spaceId}, docId=${docId}, error=${formatErr(err)})`,
      );
    }
    if (
      session.firstUnflushedAt !== undefined &&
      ctx.redis &&
      ctx.redis.isReady()
    ) {
      await saveBinaryToRedisHelper(
        ctx.redis,
        spaceId,
        docId,
        session.doc,
        session.lastFlushedRev,
        ctx.redisSnapshotTtlSeconds,
      ).catch((err: unknown) => {
        ctx.logger.warn(
          `Fallback Redis snapshot failed during Y.Doc eviction (spaceId=${spaceId}, docId=${docId}, error=${formatErr(err)})`,
        );
      });
    } else {
      await compactColdDocSnapshotIfNeeded(
        ctx,
        spaceId,
        docId,
        session,
        options?.compactionThresholdBytes,
      );
    }
  }
  removeActiveDocSessionHelper(
    ctx.activeDocs,
    ctx.spaceDocKeys,
    spaceId,
    key,
    session,
  );
  ctx.logger.debug(`Evicted inactive Y.Doc: ${key}`);
}

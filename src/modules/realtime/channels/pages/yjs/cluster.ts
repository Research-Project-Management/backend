import { Logger } from '@nestjs/common';
import type { Server } from 'socket.io';
import * as Y from 'yjs';
import { RedisCacheService, RedisPubSubService } from '@/core';
import type {
  ExternalTextOverwriteReason,
  ExternalTextSyncPolicy,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { emitToLocalRoom } from '../../../core/rooms';
import {
  PAGES_EVENTS,
  PAGES_REALTIME_DEFAULTS,
  PAGES_REDIS_CHANNELS,
  PAGES_REDIS_KEYS,
  PAGES_ROOMS,
} from '../config';
import {
  type YjsClusterRelayCommand,
  type YjsClusterRelayMessage,
  yjsDocKey,
} from '../types';
import {
  type YjsSizeTrackedSession,
  assertNever,
  reconcileExternalTextOnSession,
} from './util';

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function removeActiveDocSessionHelper(
  activeDocs: Map<string, YjsSizeTrackedSession>,
  projectDocKeys: Map<string, Set<string>>,
  projectId: string,
  key: string,
  session?: YjsSizeTrackedSession,
): void {
  const target = session ?? activeDocs.get(key);
  if (target?.flushTimeout) {
    clearTimeout(target.flushTimeout);
    target.flushTimeout = undefined;
  }
  activeDocs.delete(key);
  const projSet = projectDocKeys.get(projectId);
  if (projSet) {
    projSet.delete(key);
    if (projSet.size === 0) {
      projectDocKeys.delete(projectId);
    }
  }
  target?.doc.destroy();
}

const RELEASE_FLUSH_LOCK_LUA = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

export async function acquireFlushLockHelper(
  redis: RedisCacheService | undefined,
  instanceId: string,
  projectId: string,
  docId: string,
  lockTtlMs: number = PAGES_REALTIME_DEFAULTS.yjs.flushLockTtlMs,
): Promise<boolean> {
  if (!redis || !redis.isReady()) return true;
  const client = redis.getClient?.();
  if (!client || typeof client.set !== 'function') return true;
  const lockKey = PAGES_REDIS_KEYS.yjsFlushLock(projectId, docId);
  try {
    const res = await client.set(lockKey, instanceId, 'PX', lockTtlMs, 'NX');
    return res === 'OK';
  } catch (err: unknown) {
    // Fail-open when Redis lock acquisition encounters transient transport error
    void err;
    return true;
  }
}

export async function releaseFlushLockHelper(
  redis: RedisCacheService | undefined,
  instanceId: string,
  projectId: string,
  docId: string,
): Promise<void> {
  if (!redis || !redis.isReady()) return;
  const client = redis.getClient?.();
  if (!client) return;
  const lockKey = PAGES_REDIS_KEYS.yjsFlushLock(projectId, docId);
  if (typeof client.eval === 'function') {
    try {
      await client.eval(RELEASE_FLUSH_LOCK_LUA, 1, lockKey, instanceId);
    } catch (err: unknown) {
      // Ignore lock release failure; TTL guarantees eventual release
      void err;
    }
    return;
  }
  try {
    const owner = await client.get?.(lockKey);
    if (!owner || owner === instanceId) {
      await client.del?.(lockKey);
    }
  } catch (err: unknown) {
    // Ignore fallback lock release failure; TTL guarantees eventual release
    void err;
  }
}

export interface YjsRelaySubscriber {
  quit?: () => Promise<unknown>;
  disconnect?: () => void;
}

export async function deleteRedisSnapshotHelper(
  redis: RedisCacheService | undefined,
  logger: Logger,
  projectId: string,
  docId: string,
): Promise<void> {
  if (redis && redis.isReady()) {
    try {
      await redis.del(PAGES_REDIS_KEYS.yjsBinary(projectId, docId));
      await redis.del(PAGES_REDIS_KEYS.yjsMeta(projectId, docId));
    } catch (err: unknown) {
      logger.warn(
        `Failed to delete Redis CRDT snapshot for ${projectId}:${docId}: ${formatErr(err)}`,
      );
    }
  }
}

const YJS_V2_SNAPSHOT_MAGIC = Buffer.from([0x59, 0x4a, 0x53, 0x32]); // "YJS2"

export function encodeRedisSnapshotHelper(doc: Y.Doc): Buffer {
  const v2 = Y.encodeStateAsUpdateV2(doc);
  return Buffer.concat([YJS_V2_SNAPSHOT_MAGIC, Buffer.from(v2)]);
}

export function applyRedisSnapshotHelper(
  doc: Y.Doc,
  rawBuffer: Uint8Array,
  origin: string,
): void {
  const isV2 =
    rawBuffer.byteLength >= YJS_V2_SNAPSHOT_MAGIC.byteLength &&
    rawBuffer[0] === YJS_V2_SNAPSHOT_MAGIC[0] &&
    rawBuffer[1] === YJS_V2_SNAPSHOT_MAGIC[1] &&
    rawBuffer[2] === YJS_V2_SNAPSHOT_MAGIC[2] &&
    rawBuffer[3] === YJS_V2_SNAPSHOT_MAGIC[3];

  if (isV2) {
    Y.applyUpdateV2(
      doc,
      rawBuffer.subarray(YJS_V2_SNAPSHOT_MAGIC.byteLength),
      origin,
    );
    return;
  }
  Y.applyUpdate(doc, rawBuffer, origin);
}

export async function saveBinaryToRedisHelper(
  redis: RedisCacheService | undefined,
  projectId: string,
  docId: string,
  doc: Y.Doc,
  rev?: number,
  snapshotTtlSeconds: number = PAGES_REALTIME_DEFAULTS.yjs
    .redisSnapshotTtlSeconds,
): Promise<number> {
  if (!redis || !redis.isReady()) return 0;
  const binarySnapshot = encodeRedisSnapshotHelper(doc);
  await redis.setBuffer(
    PAGES_REDIS_KEYS.yjsBinary(projectId, docId),
    binarySnapshot,
    snapshotTtlSeconds,
  );
  if (
    typeof rev === 'number' &&
    Number.isFinite(rev) &&
    rev >= 0 &&
    typeof redis.set === 'function'
  ) {
    await redis
      .set(
        PAGES_REDIS_KEYS.yjsMeta(projectId, docId),
        { rev, updatedAt: Date.now() },
        snapshotTtlSeconds,
      )
      .catch((err: unknown) => {
        void err;
      });
  }
  return binarySnapshot.byteLength;
}

const VALID_OVERWRITE_REASONS: ReadonlySet<string> =
  new Set<ExternalTextOverwriteReason>([
    'history-restore',
    'template-hydration',
    'git-sync',
    'integration-sync',
    'rest-force',
  ]);

function isOverwriteReason(
  reason: unknown,
): reason is ExternalTextOverwriteReason {
  return typeof reason === 'string' && VALID_OVERWRITE_REASONS.has(reason);
}

function isExternalTextSyncPolicy(
  candidate: unknown,
): candidate is ExternalTextSyncPolicy {
  if (!isPlainRecord(candidate)) return false;
  if (candidate.mode === 'rebase') {
    return typeof candidate.baseText === 'string';
  }
  if (candidate.mode === 'overwrite') {
    return isOverwriteReason(candidate.reason);
  }
  return false;
}

export function parseClusterRelayMessage(
  raw: string,
): YjsClusterRelayMessage | null {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainRecord(parsed)) return null;
  if (
    typeof parsed.instanceId !== 'string' ||
    typeof parsed.projectId !== 'string' ||
    typeof parsed.docId !== 'string'
  ) {
    return null;
  }
  if (parsed.type === 'evict') {
    return {
      instanceId: parsed.instanceId,
      type: 'evict',
      projectId: parsed.projectId,
      docId: parsed.docId,
    };
  }
  if (parsed.type === 'yjs-update' && typeof parsed.updateBase64 === 'string') {
    return {
      instanceId: parsed.instanceId,
      type: 'yjs-update',
      projectId: parsed.projectId,
      docId: parsed.docId,
      updateBase64: parsed.updateBase64,
    };
  }
  if (parsed.type === 'external-text' && typeof parsed.text === 'string') {
    const policy: ExternalTextSyncPolicy | null = isExternalTextSyncPolicy(
      parsed.policy,
    )
      ? parsed.policy
      : typeof parsed.baseText === 'string'
        ? { mode: 'rebase', baseText: parsed.baseText }
        : null;
    if (!policy) return null;
    return {
      instanceId: parsed.instanceId,
      type: 'external-text',
      projectId: parsed.projectId,
      docId: parsed.docId,
      text: parsed.text,
      policy,
      ...(typeof parsed.rev === 'number' ? { rev: parsed.rev } : {}),
      ...(typeof parsed.version === 'number'
        ? { version: parsed.version }
        : {}),
    };
  }
  return null;
}

export async function initRedisClusterRelayHelper(
  redis: RedisCacheService | undefined,
  logger: Logger,
  onRawMessage: (raw: string) => void,
  pubSub?: RedisPubSubService,
): Promise<YjsRelaySubscriber | null> {
  if (pubSub?.isEnabled()) {
    const unsubscribe = await pubSub.subscribe(
      PAGES_REDIS_CHANNELS.YJS_CLUSTER,
      (_channel, raw) => onRawMessage(raw),
    );
    return {
      quit: unsubscribe,
      disconnect: () => {
        void unsubscribe();
      },
    };
  }

  if (!redis || !redis.isReady()) return null;
  const baseClient = redis.getClient?.();
  if (!baseClient || typeof baseClient.duplicate !== 'function') return null;

  try {
    const subscriber = baseClient.duplicate();
    subscriber.on('error', (err: Error) => {
      logger.warn(`Yjs Redis subscriber error: ${err.message}`);
    });
    subscriber.on('message', (channel: string, raw: string) => {
      if (channel !== PAGES_REDIS_CHANNELS.YJS_CLUSTER) return;
      onRawMessage(raw);
    });
    if (typeof subscriber.subscribe === 'function') {
      await subscriber.subscribe(PAGES_REDIS_CHANNELS.YJS_CLUSTER);
    }
    return subscriber;
  } catch (err: unknown) {
    logger.warn(`Failed to initialize Yjs Redis pub/sub relay: ${formatErr(err)}`);
    return null;
  }
}

export function publishClusterRelayHelper(
  redis: RedisCacheService | undefined,
  logger: Logger,
  instanceId: string,
  command: YjsClusterRelayCommand,
  pubSub?: RedisPubSubService,
): void {
  const fullMsg: YjsClusterRelayMessage = {
    instanceId,
    ...command,
  };

  if (pubSub?.isReady()) {
    void pubSub
      .publish(PAGES_REDIS_CHANNELS.YJS_CLUSTER, JSON.stringify(fullMsg))
      .catch((err: unknown) => {
        logger.warn(
          `Failed to publish Yjs cluster relay message: ${formatErr(err)}`,
        );
      });
    return;
  }

  if (!redis || !redis.isReady()) return;
  const client = redis.getClient?.();
  if (!client || typeof client.publish !== 'function') return;

  Promise.resolve(
    client.publish(PAGES_REDIS_CHANNELS.YJS_CLUSTER, JSON.stringify(fullMsg)),
  ).catch((err: unknown) => {
    logger.warn(
      `Failed to publish Yjs cluster relay message: ${formatErr(err)}`,
    );
  });
}

export function handleClusterRelayMessageHelper(
  ctx: {
    instanceId: string;
    activeDocs: Map<string, YjsSizeTrackedSession>;
    projectDocKeys: Map<string, Set<string>>;
    server: Server | null;
    redis?: RedisCacheService;
    logger: Logger;
    redisSnapshotTtlSeconds?: number;
    onDocUpdated?: (
      projectId: string,
      docId: string,
      session: YjsSizeTrackedSession,
    ) => void;
  },
  msg: YjsClusterRelayMessage,
): void {
  if (!msg || msg.instanceId === ctx.instanceId) return;
  const key = yjsDocKey(msg.projectId, msg.docId);
  const session = ctx.activeDocs.get(key);
  if (!session) return;

  switch (msg.type) {
    case 'evict': {
      removeActiveDocSessionHelper(
        ctx.activeDocs,
        ctx.projectDocKeys,
        msg.projectId,
        key,
        session,
      );
      return;
    }
    case 'external-text': {
      if (
        typeof msg.rev === 'number' &&
        typeof session.lastFlushedRev === 'number' &&
        msg.rev < session.lastFlushedRev
      ) {
        ctx.logger.debug(
          `Ignoring out-of-order cluster external-text for ${key} (incoming rev=${msg.rev} < session rev=${session.lastFlushedRev})`,
        );
        return;
      }

      const prevRev = session.lastFlushedRev;
      const prevVersion = session.currentVersion;
      const { frame, needsMergedFlush } = reconcileExternalTextOnSession(
        session,
        msg.text,
        msg.policy,
        'cluster-relay',
        msg.rev,
      );
      session.lastActiveAt = Date.now();
      if (typeof msg.rev === 'number' && msg.rev >= 0) {
        session.lastFlushedRev = Math.max(prevRev ?? 0, msg.rev);
      } else if (typeof prevRev === 'number' && prevRev >= 0) {
        session.lastFlushedRev = prevRev;
      }
      if (typeof msg.version === 'number' && msg.version >= 0) {
        session.currentVersion = Math.max(prevVersion ?? 0, msg.version);
      } else if (typeof prevVersion === 'number' && prevVersion >= 0) {
        session.currentVersion = prevVersion;
      }

      if (frame && ctx.server) {
        emitToLocalRoom(
          ctx.server,
          PAGES_ROOMS.doc(msg.projectId, msg.docId),
          PAGES_EVENTS.YJS_SYNC_UPDATE,
          {
            spaceId: msg.projectId,
            docId: msg.docId,
            data: frame,
          },
        );
      }

      if (needsMergedFlush) {
        ctx.onDocUpdated?.(msg.projectId, msg.docId, session);
      }

      if (ctx.redis && ctx.redis.isReady()) {
        void saveBinaryToRedisHelper(
          ctx.redis,
          msg.projectId,
          msg.docId,
          session.doc,
          session.lastFlushedRev,
          ctx.redisSnapshotTtlSeconds,
        )
          .then((bytes) => {
            if (bytes > 0) {
              session.baselineBinaryBytes = bytes;
              session.approxEncodedBytes = 0;
            }
          })
          .catch((err: unknown) => {
            ctx.logger.warn(
              `Failed to persist external-text cluster relay Y.Doc to Redis for ${msg.projectId}:${msg.docId}: ${formatErr(err)}`,
            );
          });
      }
      return;
    }
    case 'yjs-update': {
      if (msg.updateBase64) {
        const updateBuf = Buffer.from(msg.updateBase64, 'base64');
        if (updateBuf.length > 0) {
          Y.applyUpdate(session.doc, updateBuf, 'cluster-relay');
          session.approxEncodedBytes =
            (session.approxEncodedBytes ?? 0) + updateBuf.byteLength;
          session.lastActiveAt = Date.now();
        }
      }
      return;
    }
    default:
      return assertNever(msg);
  }
}

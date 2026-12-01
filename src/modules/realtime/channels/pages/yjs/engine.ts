import { Injectable, Logger, Optional, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import type { Server } from 'socket.io';
import { randomUUID } from 'node:crypto';
import { PrismaService, RedisCacheService, RedisPubSubService, SystemResourceGovernor } from '@/core';
import type {
  ExternalTextSyncPolicy,
  RelativeRangeBatchItem,
  ResolvedLineColRange,
  ResolvedRelativeRange,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { DocstoreService } from '@/modules/pages/docstore/docstore.service';
import {
  PAGES_REALTIME_DEFAULTS,
  PAGES_REDIS_KEYS,
  PagesRealtimeConfigService,
  type PagesYjsConfig,
} from '../config';
import { YjsSyncProtocol, YjsUpdateValidator } from './sync';
import {
  type ActiveDocSession,
  type SyncMessageResult,
  type YjsClusterRelayCommand,
  type YjsClusterRelayMessage,
  yjsDocKey,
} from '../types';
import {
  type YjsRelaySubscriber,
  applyRedisSnapshotHelper,
  deleteRedisSnapshotHelper,
  handleClusterRelayMessageHelper,
  initRedisClusterRelayHelper,
  parseClusterRelayMessage,
  publishClusterRelayHelper,
  saveBinaryToRedisHelper,
} from './cluster';
import {
  type YjsPersistenceContext,
  evictDocHelper,
  executeFlushDocHelper,
  hydrateOrInitYDocSessionHelper,
} from './persistence';
import {
  type YjsSizeTrackedSession,
  reconcileExternalTextOnSession,
  resolveColdRedisRelativeRange,
  resolveColdRedisRelativeRangesBatch,
  resolveSessionRelativeRange,
  resolveSessionRelativeRangesBatch,
} from './util';

export type {
  ActiveDocSession,
  SyncMessageResult,
  YjsClusterRelayCommand,
  YjsClusterRelayMessage,
  YjsSizeTrackedSession,
};

const formatErr = (err: unknown): string => (err instanceof Error ? err.message : String(err));

@Injectable()
export class YjsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(YjsService.name);
  public readonly instanceId = randomUUID();
  private pubSubSubscriber: YjsRelaySubscriber | null = null;

  private readonly activeDocs = new Map<string, YjsSizeTrackedSession>();
  private readonly projectDocKeys = new Map<string, Set<string>>();
  private readonly inFlightDocInits = new Map<string, Promise<YjsSizeTrackedSession>>();
  private readonly inFlightFlushes = new Map<string, Promise<void>>();
  private readonly yjsConfig: PagesYjsConfig;
  private sweepTimer: NodeJS.Timeout | null = null;
  private isSweeping = false;

  private readonly validator: YjsUpdateValidator;
  private readonly syncProtocol: YjsSyncProtocol;
  private server: Server | null = null;

  constructor(
    @Optional() private readonly redis?: RedisCacheService,
    @Optional() private readonly docstoreService?: DocstoreService,
    @Optional() validator?: YjsUpdateValidator,
    @Optional() private readonly config?: PagesRealtimeConfigService,
    @Optional() private readonly resourceGovernor?: SystemResourceGovernor,
    @Optional() private readonly pubSub?: RedisPubSubService,
    @Optional() private readonly prisma?: PrismaService,
  ) {
    this.yjsConfig = {
      ...PAGES_REALTIME_DEFAULTS.yjs,
      ...this.config?.getYjsConfig?.(),
    };
    this.validator = validator ?? new YjsUpdateValidator();
    this.syncProtocol = new YjsSyncProtocol(this.validator, this.logger, this.config);
    this.startIdleSweeper();
  }

  private getPersistenceContext(): YjsPersistenceContext {
    return {
      instanceId: this.instanceId,
      logger: this.logger,
      redis: this.redis,
      pubSub: this.pubSub,
      docstoreService: this.docstoreService,
      prisma: this.prisma,
      server: this.server,
      activeDocs: this.activeDocs,
      projectDocKeys: this.projectDocKeys,
      inFlightFlushes: this.inFlightFlushes,
      flushDebounceMs: this.yjsConfig.flushDebounceMs,
      flushRetryDelayMs: this.yjsConfig.flushRetryDelayMs,
      flushLockTtlMs: this.yjsConfig.flushLockTtlMs,
      redisSnapshotTtlSeconds: this.yjsConfig.redisSnapshotTtlSeconds,
      flushDoc: (projectId, docId) => this.flushDoc(projectId, docId),
      evictDoc: (projectId, docId, options) => this.evictDoc(projectId, docId, options),
      onDocUpdated: (projectId, docId, session) =>
        this.handleDocUpdated(projectId, docId, session),
    };
  }

  public setServer(server: Server): void {
    this.server = server;
  }

  private startIdleSweeper(): void {
    this.sweepTimer = setInterval(() => {
      this.sweepIdleDocs().catch((err: unknown) => {
        this.logger.warn(`Error during Y.Doc idle sweep: ${formatErr(err)}`);
      });
    }, this.yjsConfig.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  public async sweepIdleDocs(): Promise<number> {
    if (this.isSweeping) return 0;
    this.isSweeping = true;
    try {
      const now = Date.now();
      let evictedCount = 0;
      const advise = () =>
        this.resourceGovernor?.adviseEviction({
          activeCount: this.activeDocs.size,
          baseIdleTtlMs: this.yjsConfig.idleThresholdMs,
          hardCap: this.yjsConfig.maxActiveDocs,
        });
      const idleTtlMs = advise()?.effectiveIdleTtlMs ?? this.yjsConfig.idleThresholdMs;

      for (const session of [...this.activeDocs.values()]) {
        if (now - session.lastActiveAt > idleTtlMs) {
          await this.evictDoc(session.projectId, session.docId);
          evictedCount++;
        }
      }

      const targetEvictions =
        advise()?.targetEvictions ??
        Math.max(0, this.activeDocs.size - this.yjsConfig.maxActiveDocs);
      if (targetEvictions > 0) {
        const sorted = [...this.activeDocs.values()].sort(
          (a, b) => a.lastActiveAt - b.lastActiveAt,
        );
        for (let i = 0; i < Math.min(targetEvictions, sorted.length); i++) {
          await this.evictDoc(sorted[i].projectId, sorted[i].docId);
          evictedCount++;
        }
      }
      return evictedCount;
    } finally {
      this.isSweeping = false;
    }
  }

  public async onModuleInit(): Promise<void> {
    this.pubSubSubscriber = await initRedisClusterRelayHelper(
      this.redis,
      this.logger,
      (raw) => {
        try {
          const parsed = parseClusterRelayMessage(raw);
          if (parsed) this.handleClusterRelayMessage(parsed);
        } catch (err: unknown) {
          this.logger.warn(`Invalid Yjs cluster relay payload: ${formatErr(err)}`);
        }
      },
      this.pubSub,
    );
  }

  public handleClusterRelayMessage(msg: YjsClusterRelayMessage): void {
    handleClusterRelayMessageHelper(this.getPersistenceContext(), msg);
  }

  public async onModuleDestroy(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.pubSubSubscriber) {
      try {
        await this.pubSubSubscriber.quit?.();
      } catch (_err: unknown) {
        // Fall back to hard disconnect if graceful Redis quit fails
        this.pubSubSubscriber.disconnect?.();
      }
      this.pubSubSubscriber = null;
    }
    for (const key of Array.from(this.activeDocs.keys())) {
      const session = this.activeDocs.get(key);
      if (session) {
        await this.evictDoc(session.projectId, session.docId).catch((err: unknown) =>
          this.logger.error(
            `Failed to flush/evict ${key} during shutdown: ${formatErr(err)}`,
          ),
        );
      }
    }
    this.activeDocs.clear();
    this.projectDocKeys.clear();
  }

  public deleteRedisSnapshot(projectId: string, docId: string): Promise<void> {
    return deleteRedisSnapshotHelper(this.redis, this.logger, projectId, docId);
  }

  public async getOrCreateDoc(
    projectId: string,
    docId: string,
  ): Promise<YjsSizeTrackedSession> {
    const key = yjsDocKey(projectId, docId);
    const existing = this.activeDocs.get(key);
    if (existing) {
      existing.lastActiveAt = Date.now();
      return existing;
    }
    const inFlight = this.inFlightDocInits.get(key);
    if (inFlight) return inFlight;

    const initPromise = hydrateOrInitYDocSessionHelper(
      this.getPersistenceContext(),
      projectId,
      docId,
    ).finally(() => {
      this.inFlightDocInits.delete(key);
    });
    this.inFlightDocInits.set(key, initPromise);
    return initPromise;
  }

  public handleSyncMessage(
    projectId: string,
    docId: string,
    data: Uint8Array | Buffer | number[] | string,
    origin: string,
  ): Promise<SyncMessageResult> {
    return this.getOrCreateDoc(projectId, docId).then((s) =>
      this.syncProtocol.handleSyncMessage(s, projectId, docId, data, origin),
    );
  }

  public handleSyncStep1(projectId: string, docId: string, stateVector: Uint8Array | Buffer | number[] | string): Promise<Buffer> {
    return this.getOrCreateDoc(projectId, docId).then((s) => this.syncProtocol.handleSyncStep1(s, stateVector));
  }

  public handleSyncStep2(projectId: string, docId: string, update: Uint8Array | Buffer | number[] | string, origin: string): Promise<Buffer> {
    return this.getOrCreateDoc(projectId, docId).then((s) => this.syncProtocol.handleSyncStep2(s, update, origin));
  }

  public handleSyncUpdate(projectId: string, docId: string, update: Uint8Array | Buffer | number[] | string, origin: string): Promise<Buffer> {
    return this.getOrCreateDoc(projectId, docId).then((s) => this.syncProtocol.handleSyncUpdate(s, update, origin));
  }

  public isActive(projectId: string, docId: string): boolean {
    return this.activeDocs.has(yjsDocKey(projectId, docId));
  }

  public async resolveRelativeRange(
    projectId: string,
    docId: string,
    anchorStart: Uint8Array,
    anchorEnd?: Uint8Array | null,
    targetText?: string,
  ): Promise<ResolvedRelativeRange | null> {
    if (!anchorStart || anchorStart.byteLength === 0) return null;
    const session = this.activeDocs.get(yjsDocKey(projectId, docId));
    return session
      ? resolveSessionRelativeRange(session, anchorStart, anchorEnd, targetText)
      : resolveColdRedisRelativeRange(this.redis, this.logger, applyRedisSnapshotHelper, projectId, docId, anchorStart, anchorEnd, targetText);
  }

  public async resolveRelativeRangesBatch(
    projectId: string,
    docId: string,
    items: ReadonlyArray<RelativeRangeBatchItem>,
    targetText?: string,
  ): Promise<Map<string, ResolvedLineColRange>> {
    if (!items || items.length === 0) return new Map();
    const session = this.activeDocs.get(yjsDocKey(projectId, docId));
    return session
      ? resolveSessionRelativeRangesBatch(session, items, targetText)
      : resolveColdRedisRelativeRangesBatch(this.redis, this.logger, applyRedisSnapshotHelper, projectId, docId, items, targetText);
  }

  public hasUnflushedChanges(projectId: string, docId: string): boolean {
    const session = this.activeDocs.get(yjsDocKey(projectId, docId));
    return Boolean(
      session &&
      (session.firstUnflushedAt !== undefined ||
        session.yText.toString() !== session.lastFlushedText),
    );
  }

  public replaceTextIfActive(
    projectId: string,
    docId: string,
    nextText: string,
    policy: ExternalTextSyncPolicy,
    incomingRev?: number,
  ): Buffer | null {
    const session = this.activeDocs.get(yjsDocKey(projectId, docId));
    if (
      !session ||
      (typeof incomingRev === 'number' &&
        typeof session.lastFlushedRev === 'number' &&
        incomingRev < session.lastFlushedRev)
    ) {
      return null;
    }
    const { frame, needsMergedFlush } = reconcileExternalTextOnSession(
      session,
      nextText,
      policy,
      'rest-api',
      incomingRev,
    );
    if (needsMergedFlush) this.handleDocUpdated(projectId, docId, session);
    return frame;
  }

  public async applyExternalTextAndSyncRedis(
    projectId: string,
    docId: string,
    nextText: string,
    policy: ExternalTextSyncPolicy,
    incomingRev?: number,
  ): Promise<{ active: boolean; frame: Buffer | null }> {
    const key = yjsDocKey(projectId, docId);
    const inFlight = this.inFlightFlushes.get(key);
    if (inFlight) {
      await inFlight.catch(() => undefined);
    }
    const freshDoc =
      typeof this.docstoreService?.getDoc === 'function'
        ? await this.docstoreService.getDoc(projectId, docId).catch(() => null)
        : null;
    const effectiveRev = incomingRev ?? freshDoc?.rev;
    const activeSession = this.activeDocs.get(key);

    if (
      activeSession &&
      typeof effectiveRev === 'number' &&
      typeof activeSession.lastFlushedRev === 'number' &&
      effectiveRev < activeSession.lastFlushedRev
    ) {
      return { active: true, frame: null };
    }

    publishClusterRelayHelper(
      this.redis,
      this.logger,
      this.instanceId,
      {
        type: 'external-text',
        projectId,
        docId,
        text: nextText,
        policy,
        ...(effectiveRev !== undefined ? { rev: effectiveRev } : {}),
        ...(freshDoc?.version !== undefined ? { version: freshDoc.version } : {}),
      },
      this.pubSub,
    );

    if (!this.isActive(projectId, docId)) {
      if (
        typeof effectiveRev === 'number' &&
        this.redis?.isReady() &&
        typeof this.redis.get === 'function'
      ) {
        const meta = await this.redis
          .get<{ rev?: number }>(PAGES_REDIS_KEYS.yjsMeta(projectId, docId))
          .catch(() => null);
        if (typeof meta?.rev === 'number' && effectiveRev < meta.rev) {
          return { active: false, frame: null };
        }
      }
      await this.deleteRedisSnapshot(projectId, docId);
      return { active: false, frame: null };
    }

    const prevRev = activeSession?.lastFlushedRev;
    const frame = this.replaceTextIfActive(projectId, docId, nextText, policy, effectiveRev);
    const session = this.activeDocs.get(key);
    if (session) {
      if (effectiveRev !== undefined) {
        session.lastFlushedRev = Math.max(prevRev ?? 0, effectiveRev);
      } else if (prevRev !== undefined) {
        session.lastFlushedRev = prevRev;
      }
      if (freshDoc?.version !== undefined) session.currentVersion = freshDoc.version;
      await saveBinaryToRedisHelper(
        this.redis,
        projectId,
        docId,
        session.doc,
        session.lastFlushedRev,
        this.yjsConfig.redisSnapshotTtlSeconds,
      )
        .then((bytes) => {
          if (bytes > 0) {
            session.baselineBinaryBytes = bytes;
            session.approxEncodedBytes = 0;
          }
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Failed to persist external text Y.Doc to Redis for ${projectId}:${docId}: ${formatErr(err)}`,
          );
        });
    }
    return { active: true, frame };
  }

  public async flushDoc(projectId: string, docId: string): Promise<void> {
    const key = yjsDocKey(projectId, docId);
    const existingFlush = this.inFlightFlushes.get(key);
    if (existingFlush) {
      await existingFlush;
      if (this.hasUnflushedChanges(projectId, docId)) return this.flushDoc(projectId, docId);
      return;
    }
    const session = this.activeDocs.get(key);
    if (!session) return;

    const flushPromise = executeFlushDocHelper(this.getPersistenceContext(), projectId, docId, key, session);
    this.inFlightFlushes.set(key, flushPromise);
    try {
      await flushPromise;
    } finally {
      if (this.inFlightFlushes.get(key) === flushPromise) this.inFlightFlushes.delete(key);
    }
  }

  public async flushProjectDocs(projectId: string): Promise<string[]> {
    const docKeys = this.projectDocKeys.get(projectId);
    if (!docKeys || docKeys.size === 0) return [];
    const candidates = [...docKeys]
      .map((key) => this.activeDocs.get(key))
      .filter((s): s is YjsSizeTrackedSession => Boolean(s));
    if (candidates.length === 0) return [];

    const flushedDocIds: string[] = [];
    await Promise.all(
      candidates.map(async (s) => {
        await this.flushDoc(s.projectId, s.docId);
        if (!this.hasUnflushedChanges(s.projectId, s.docId)) {
          flushedDocIds.push(s.docId);
        }
      }),
    );
    return flushedDocIds;
  }

  public async flushProject(projectId: string): Promise<number> {
    return (await this.flushProjectDocs(projectId)).length;
  }

  public evictProjectDocs(
    projectId: string,
    options?: { skipFlush?: boolean },
  ): Promise<void> {
    const docKeys = [...(this.projectDocKeys.get(projectId) ?? [])];
    return Promise.all(
      docKeys.map((key) => {
        const s = this.activeDocs.get(key);
        return s ? this.evictDoc(s.projectId, s.docId, options) : Promise.resolve();
      }),
    ).then(() => undefined);
  }

  public evictDoc(
    projectId: string,
    docId: string,
    options?: { skipFlush?: boolean; compactionThresholdBytes?: number },
  ): Promise<void> {
    return evictDocHelper(this.getPersistenceContext(), projectId, docId, options);
  }

  private handleDocUpdated(
    projectId: string,
    docId: string,
    session: YjsSizeTrackedSession,
  ): void {
    const now = Date.now();
    session.lastActiveAt = now;
    if (!session.firstUnflushedAt) session.firstUnflushedAt = now;

    if (now - session.firstUnflushedAt >= this.yjsConfig.maxFlushDelayMs) {
      if (session.flushTimeout) {
        clearTimeout(session.flushTimeout);
        session.flushTimeout = undefined;
      }
      this.flushDoc(projectId, docId).catch((err: unknown) => {
        this.logger.warn(`Bounded flush failed for ${projectId}:${docId}: ${formatErr(err)}`);
      });
      return;
    }

    if (session.flushTimeout) clearTimeout(session.flushTimeout);
    session.flushTimeout = setTimeout(() => {
      this.flushDoc(projectId, docId).catch((err: unknown) => {
        this.logger.warn(
          `Debounced flush failed for ${projectId}:${docId}: ${formatErr(err)}`,
        );
      });
    }, this.yjsConfig.flushDebounceMs);
    session.flushTimeout.unref?.();
  }
}

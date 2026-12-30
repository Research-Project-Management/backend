/**
 * modules/bff/bff.cache.ts
 * Cohesive BFF caching layer:
 * - O(1) Epoch / Generation-Pointer keyspace versioning (eliminates O(K_global) Redis SCAN)
 * - Singleflight request coalescing (prevents Cache Stampede & stale cross-epoch writes)
 * - Refresh write-back (bypassRead skips cache read but still refreshes Redis)
 * - Event-driven invalidation on domain events (project.**, work-item.**, experiment.realtime.**)
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService, Singleflight } from '@/core';

export const BFF_CACHE_TTL_SECONDS = {
  spaceShell: 20,
  projectBootstrap: 15,
  experimentsBootstrap: 15,
  spaceEpoch: 86_400,
} as const;

export const BFF_CACHE_KEYS = {
  spaceShell: (userId: string): string => `flux:bff:web:space-shell:${userId}`,
  spaceEpoch: (spaceId: string): string => `flux:bff:web:epoch:${spaceId}`,
  spaceBootstrap: (spaceId: string, epoch: number, userId: string): string =>
    `flux:bff:web:space-bootstrap:${spaceId}:v${epoch}:${userId}`,
  experimentsBootstrap: (
    spaceId: string,
    epoch: number,
    limit: number,
  ): string =>
    `flux:bff:web:experiments-bootstrap:${spaceId}:v${epoch}:${limit}`,
} as const;

export const EXPERIMENTS_BFF_INVALIDATION_EVENTS: string[] = [
  'experiment.realtime.group_changed',
  'experiment.realtime.run_created',
  'experiment.realtime.run_updated',
  'experiment.realtime.run_deleted',
  'experiment.realtime.sweep_changed',
  'experiment.realtime.artifact_changed',
  'experiment.realtime.protocol_changed',
  'experiment.realtime.capsule_changed',
  'experiment.realtime.run_metrics_appended',
  'experiment.realtime.run_evaluations_appended',
];

export interface BffCachedResult<T> {
  value: T;
  cacheHit: boolean;
}

export interface BffDomainChangeEvent {
  entityId?: string;
  projectId?: string;
  spaceId?: string;
  verb?: string;
  actorId?: string;
  userId?: string;
  targetUserId?: string;
  oldValue?: string;
  newValue?: string;
}

function parseSpaceEpoch(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.trunc(parsed);
  }
  return 0;
}

@Injectable()
export class BffCacheService {
  private readonly logger = new Logger(BffCacheService.name);
  private readonly singleflight = new Singleflight();

  constructor(@Optional() private readonly cache?: RedisCacheService) {}

  async getSpaceEpoch(spaceId: string): Promise<number> {
    if (!this.cache || !spaceId) return 0;
    try {
      const raw = await this.cache.get<number | string>(
        BFF_CACHE_KEYS.spaceEpoch(spaceId),
      );
      return parseSpaceEpoch(raw);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BFF epoch read failed for "${spaceId}": ${msg}`);
      return 0;
    }
  }

  async bumpSpaceEpoch(spaceId: string): Promise<number> {
    if (!this.cache || !spaceId) return 0;
    const epochKey = BFF_CACHE_KEYS.spaceEpoch(spaceId);
    if (typeof this.cache.incr === 'function') {
      try {
        const next = await this.cache.incr(epochKey);
        if (next > 0) return next;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`BFF epoch incr failed for "${spaceId}": ${msg}`);
      }
    }
    const next = (await this.getSpaceEpoch(spaceId)) + 1;
    await this.cache.set(epochKey, next, BFF_CACHE_TTL_SECONDS.spaceEpoch);
    return next;
  }

  async getSpaceVersionedOrCompute<T>(
    spaceId: string,
    buildKey: (epoch: number) => string,
    options: { ttlSeconds: number; bypassRead?: boolean },
    compute: () => Promise<{ value: T; cacheable: boolean }>,
  ): Promise<BffCachedResult<T>> {
    const epoch = await this.getSpaceEpoch(spaceId);
    return this.getOrCompute(buildKey(epoch), options, compute);
  }

  async getOrCompute<T>(
    key: string,
    options: { ttlSeconds: number; bypassRead?: boolean },
    compute: () => Promise<{ value: T; cacheable: boolean }>,
  ): Promise<BffCachedResult<T>> {
    const { ttlSeconds, bypassRead = false } = options;

    if (!bypassRead && ttlSeconds > 0 && this.cache) {
      try {
        const cached = await this.cache.get<T>(key);
        if (cached !== null) {
          return { value: cached, cacheHit: true };
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`BFF cache read failed for "${key}": ${msg}`);
      }
    }

    const executeAndWrite = async (): Promise<T> => {
      const { value, cacheable } = await compute();
      if (cacheable && ttlSeconds > 0 && this.cache) {
        try {
          await this.cache.set(key, value, ttlSeconds);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`BFF cache write failed for "${key}": ${msg}`);
        }
      }
      return value;
    };

    const singleflightKey = bypassRead ? `${key}:refresh` : key;
    const value = await this.singleflight.run(singleflightKey, executeAndWrite);

    return { value, cacheHit: false };
  }

  getInFlightCount(): number {
    return this.singleflight.size;
  }

  @OnEvent('project.**', { async: true })
  async handleProjectChanged(event: BffDomainChangeEvent): Promise<void> {
    if (!this.cache) return;

    try {
      // Scope is authoritative for cache invalidation. `entityId` may be an
      // item/member ID and must never be used as a space epoch key.
      const spaceId = event.spaceId || event.projectId || event.entityId;
      const affectedUsers = new Set<string>(
        [
          event.actorId,
          event.userId,
          event.targetUserId,
          event.verb === 'member_removed' ? event.oldValue : undefined,
          event.verb === 'member_added' ? event.newValue : undefined,
          event.verb === 'ownership_transferred' ? event.oldValue : undefined,
          event.verb === 'ownership_transferred' ? event.newValue : undefined,
        ].filter((id): id is string => typeof id === 'string' && id.length > 0),
      );

      const tasks: Promise<unknown>[] = [];
      if (spaceId) {
        tasks.push(this.bumpSpaceEpoch(spaceId));
      }
      for (const uid of affectedUsers) {
        tasks.push(this.cache.del(BFF_CACHE_KEYS.spaceShell(uid)));
      }

      await Promise.all(tasks);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BFF project cache invalidation failed: ${msg}`);
    }
  }

  @OnEvent('work-item.**', { async: true })
  async handleWorkItemChanged(event: BffDomainChangeEvent): Promise<void> {
    if (!this.cache) return;

    try {
      const tasks: Promise<unknown>[] = [];
      const spaceId = event.spaceId || event.projectId;
      if (spaceId) {
        tasks.push(this.bumpSpaceEpoch(spaceId));
      }
      const actorId = event.actorId || event.userId;
      if (actorId) {
        tasks.push(this.cache.del(BFF_CACHE_KEYS.spaceShell(actorId)));
      }

      await Promise.all(tasks);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BFF work-item cache invalidation failed: ${msg}`);
    }
  }

  @OnEvent(EXPERIMENTS_BFF_INVALIDATION_EVENTS, { async: true })
  async handleExperimentsChanged(event: { spaceId?: string }): Promise<void> {
    if (!this.cache || !event.spaceId) return;

    try {
      await this.bumpSpaceEpoch(event.spaceId);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`BFF experiments cache invalidation failed: ${msg}`);
    }
  }
}

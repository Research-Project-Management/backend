import { Injectable, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { EXPERIMENTS_REDIS_KEYS } from './types/redis-keys.type';

function parseEpochValue(raw: unknown): number {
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
export class ExperimentsCacheService {
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(@Optional() private readonly cache?: RedisCacheService) {}

  async getEpoch(epochKey: string): Promise<number> {
    if (!this.cache) return 0;
    try {
      const raw = await this.cache.get<number | string>(epochKey);
      return parseEpochValue(raw);
    } catch (_err) {
      // Fallback to epoch 0 when Redis read fails
      return 0;
    }
  }

  async bumpEpoch(epochKey: string): Promise<number> {
    if (!this.cache) return 0;
    try {
      if (typeof this.cache.incr === 'function') {
        const next = await this.cache.incr(epochKey);
        if (next > 0) return next;
      }
      const next = (await this.getEpoch(epochKey)) + 1;
      await this.cache.set(
        epochKey,
        next,
        EXPERIMENTS_REDIS_KEYS.epochTtlSeconds,
      );
      return next;
    } catch (_err) {
      // Best-effort epoch invalidation
      return 0;
    }
  }

  async getVersionedOrCompute<T>(
    epochKey: string,
    buildKey: (epoch: number) => string,
    ttlSeconds: number,
    compute: () => Promise<T>,
  ): Promise<T> {
    const epoch = await this.getEpoch(epochKey);
    return this.getOrCompute(buildKey(epoch), ttlSeconds, compute);
  }

  async getOrCompute<T>(
    key: string,
    ttlSeconds: number,
    compute: () => Promise<T>,
  ): Promise<T> {
    if (this.cache) {
      let cached: T | null | undefined;
      try {
        cached = await this.cache.get<T>(key);
      } catch (_err) {
        // Fallback to DB on Redis read failure
      }
      if (cached !== null && cached !== undefined) {
        return cached;
      }
    }

    const existing = this.inflight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const promise = (async (): Promise<T> => {
      const fresh = await compute();
      if (this.cache && fresh !== undefined) {
        try {
          await this.cache.set(key, fresh, ttlSeconds);
        } catch (_err) {
          // Best-effort cache write
        }
      }
      return fresh;
    })().finally(() => {
      this.inflight.delete(key);
    });

    this.inflight.set(key, promise);
    return promise;
  }

  async invalidateGroups(spaceId: string): Promise<void> {
    if (!this.cache || !spaceId) return;
    await this.bumpEpoch(EXPERIMENTS_REDIS_KEYS.groupsEpoch(spaceId));
  }

  async invalidateFacets(spaceId: string): Promise<void> {
    if (!this.cache || !spaceId) return;
    await this.bumpEpoch(EXPERIMENTS_REDIS_KEYS.facetsEpoch(spaceId));
  }
}

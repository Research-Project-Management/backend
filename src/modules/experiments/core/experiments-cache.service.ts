import { Injectable, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { EXPERIMENTS_REDIS_KEYS } from './types/redis-keys.type';

@Injectable()
export class ExperimentsCacheService {
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(@Optional() private readonly cache?: RedisCacheService) {}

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
    try {
      await this.cache.delPattern(
        EXPERIMENTS_REDIS_KEYS.groupsPattern(spaceId),
      );
    } catch (_err) {
      // Best-effort cache invalidation
    }
  }

  async invalidateFacets(spaceId: string): Promise<void> {
    if (!this.cache || !spaceId) return;
    try {
      await this.cache.delPattern(
        EXPERIMENTS_REDIS_KEYS.facetsPattern(spaceId),
      );
    } catch (_err) {
      // Best-effort cache invalidation
    }
  }
}

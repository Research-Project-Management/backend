import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService, RedisCacheService } from '@/core';
import { EXPERIMENTS_REDIS_KEYS } from '@/modules/experiments/core/types/redis-keys.type';
import { ExperimentsCacheService } from '@/modules/experiments/core/experiments-cache.service';
import { ExperimentsCacheInvalidationListener } from '@/modules/experiments/core/experiments-cache-invalidation.service';
import { GovernanceRepository } from '@/modules/experiments/governance/governance.repository';

describe('Experiments Redis Cache & Boundary', () => {
  describe('ExperimentsCacheService', () => {
    it('returns cached value on hit without invoking compute', async () => {
      const get = jest.fn().mockResolvedValue([{ id: 'exp-1' }]);
      const set = jest.fn();
      const cache = new ExperimentsCacheService(
        fromPartial<RedisCacheService>({ get, set }),
      );
      const compute = jest.fn();

      const res = await cache.getOrCompute(
        'flux:exp:groups:s1:active:any',
        60,
        compute,
      );

      expect(res).toEqual([{ id: 'exp-1' }]);
      expect(compute).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    });

    it('coalesces concurrent misses via single-flight and writes back to Redis', async () => {
      const get = jest.fn().mockResolvedValue(null);
      const set = jest.fn().mockResolvedValue(undefined);
      const cache = new ExperimentsCacheService(
        fromPartial<RedisCacheService>({ get, set }),
      );
      const compute = jest.fn().mockResolvedValue({ counts: { all: 5 } });

      const [r1, r2] = await Promise.all([
        cache.getOrCompute('flux:exp:facets:s1:all', 30, compute),
        cache.getOrCompute('flux:exp:facets:s1:all', 30, compute),
      ]);

      expect(r1).toEqual({ counts: { all: 5 } });
      expect(r2).toEqual({ counts: { all: 5 } });
      expect(compute).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith(
        'flux:exp:facets:s1:all',
        { counts: { all: 5 } },
        30,
      );
    });

    it('falls back gracefully to compute when Redis throws', async () => {
      const cache = new ExperimentsCacheService(
        fromPartial<RedisCacheService>({
          get: jest.fn().mockRejectedValue(new Error('redis down')),
          set: jest.fn().mockRejectedValue(new Error('redis down')),
        }),
      );
      const compute = jest.fn().mockResolvedValue(['ok']);

      const res = await cache.getOrCompute(
        'flux:exp:groups:s1:active:any',
        60,
        compute,
      );
      expect(res).toEqual(['ok']);
      expect(compute).toHaveBeenCalledTimes(1);
    });
  });

  describe('GovernanceRepository Redis token cache & eviction', () => {
    it('serves active token from Redis, throttles lastUsedAt, and evicts keys on revokeToken', async () => {
      const tokenHash = 'hash-abc';
      const tokenId = 'tok-1';
      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const redisToken = JSON.parse(
        JSON.stringify({
          id: tokenId,
          spaceId: 'space-1',
          tokenHash,
          revokedAt: null,
          expiresAt: futureIso,
        }),
      );

      const store = new Map<string, unknown>();
      const get = jest.fn(async <T>(k: string) => (store.get(k) as T) ?? null);
      const set = jest.fn(async (k: string, v: unknown) => {
        store.set(k, v);
      });
      const del = jest.fn(async (k: string) => {
        store.delete(k);
        return 1;
      });

      const findFirst = jest.fn().mockResolvedValue({ tokenHash });
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const prisma = fromPartial<PrismaService>({
        experimentToken: {
          findFirst,
          updateMany,
        },
      });

      const repo = new GovernanceRepository(
        prisma,
        fromPartial<RedisCacheService>({ get, set, del }),
      );

      store.set(EXPERIMENTS_REDIS_KEYS.token(tokenHash), redisToken);

      const active = await repo.findActiveTokenByHash(tokenHash);
      expect(active?.id).toBe(tokenId);
      expect(findFirst).not.toHaveBeenCalled();

      // First touch hits DB & records Redis throttle key; second touch skips DB
      await repo.touchTokenLastUsed(tokenId);
      await repo.touchTokenLastUsed(tokenId);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(store.has(EXPERIMENTS_REDIS_KEYS.tokenTouched(tokenId))).toBe(
        true,
      );

      // Revoke evicts both token and touched keys
      await repo.revokeToken('space-1', tokenId);
      expect(del).toHaveBeenCalledWith(EXPERIMENTS_REDIS_KEYS.token(tokenHash));
      expect(del).toHaveBeenCalledWith(
        EXPERIMENTS_REDIS_KEYS.tokenTouched(tokenId),
      );
      expect(store.has(EXPERIMENTS_REDIS_KEYS.token(tokenHash))).toBe(false);
    });
  });

  describe('ExperimentsCacheInvalidationListener (O(1) Epoch Versioning)', () => {
    it('invalidates groups & facets in O(1) via INCR epoch bumps without scanning global keyspace (delPattern = 0)', async () => {
      const store = new Map<string, unknown>();
      const get = jest.fn(async <T>(k: string) => (store.get(k) as T) ?? null);
      const set = jest.fn(async (k: string, v: unknown) => {
        store.set(k, v);
      });
      const incr = jest.fn(async (k: string) => {
        const next = (Number(store.get(k)) || 0) + 1;
        store.set(k, next);
        return next;
      });
      const delPattern = jest.fn();

      const expCache = new ExperimentsCacheService(
        fromPartial<RedisCacheService>({ get, set, incr, delPattern }),
      );
      const listener = new ExperimentsCacheInvalidationListener(expCache);
      const computeGroups = jest
        .fn()
        .mockResolvedValueOnce([{ id: 'exp-v0' }])
        .mockResolvedValueOnce([{ id: 'exp-v1' }]);

      const first = await expCache.getVersionedOrCompute(
        EXPERIMENTS_REDIS_KEYS.groupsEpoch('space-42'),
        (epoch) =>
          EXPERIMENTS_REDIS_KEYS.groups('space-42', false, undefined, epoch),
        60,
        computeGroups,
      );
      expect(first).toEqual([{ id: 'exp-v0' }]);

      await listener.handleGroupChanged({ spaceId: 'space-42' });
      expect(incr).toHaveBeenCalledWith(
        EXPERIMENTS_REDIS_KEYS.groupsEpoch('space-42'),
      );
      expect(delPattern).not.toHaveBeenCalled();

      const afterInvalidation = await expCache.getVersionedOrCompute(
        EXPERIMENTS_REDIS_KEYS.groupsEpoch('space-42'),
        (epoch) =>
          EXPERIMENTS_REDIS_KEYS.groups('space-42', false, undefined, epoch),
        60,
        computeGroups,
      );
      expect(afterInvalidation).toEqual([{ id: 'exp-v1' }]);
      expect(computeGroups).toHaveBeenCalledTimes(2);

      incr.mockClear();
      await listener.handleRunCreated({ spaceId: 'space-42' });
      await listener.handleRunUpdated({ spaceId: 'space-42' });
      await listener.handleRunDeleted({ spaceId: 'space-42' });

      expect(incr).toHaveBeenCalledTimes(3);
      expect(incr).toHaveBeenCalledWith(
        EXPERIMENTS_REDIS_KEYS.facetsEpoch('space-42'),
      );
      expect(delPattern).not.toHaveBeenCalled();
    });
  });
});

import { Injectable, Optional } from '@nestjs/common';
import type { ExperimentToken, Prisma } from '@prisma/client';
import { LRUCache } from 'lru-cache';
import { PrismaService, RedisCacheService } from '@/core';
import type { SweepMethod } from '../core/types/experiments.type';
import { EXPERIMENTS_REDIS_KEYS } from '../core/types/redis-keys.type';

const TOKEN_AUTH_CACHE_TTL_MS = 60_000;
const TOKEN_LAST_USED_THROTTLE_MS = 5 * 60_000;

@Injectable()
export class GovernanceRepository {
  private readonly tokenCache = new LRUCache<string, ExperimentToken>({
    max: 1024,
    ttl: TOKEN_AUTH_CACHE_TTL_MS,
  });

  private readonly lastTouchedAt = new LRUCache<string, number>({
    max: 1024,
    ttl: TOKEN_LAST_USED_THROTTLE_MS,
  });

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redisCache?: RedisCacheService,
  ) {}

  listProtocols(spaceId: string) {
    return this.prisma.experimentProtocol.findMany({
      where: { spaceId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
    });
  }

  findProtocolById(spaceId: string, id: string) {
    return this.prisma.experimentProtocol.findFirst({
      where: { id, spaceId, deletedAt: null },
    });
  }

  createProtocol(data: Prisma.ExperimentProtocolUncheckedCreateInput) {
    return this.prisma.experimentProtocol.create({ data });
  }

  updateProtocol(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentProtocolUncheckedUpdateInput,
  ) {
    return this.prisma.experimentProtocol.updateMany({
      where: { id, spaceId, deletedAt: null },
      data,
    });
  }

  softDeleteProtocol(spaceId: string, id: string) {
    return this.prisma.experimentProtocol.updateMany({
      where: { id, spaceId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  listSweeps(spaceId: string, experimentId?: string, method?: SweepMethod) {
    return this.prisma.experimentSweep.findMany({
      where: {
        spaceId,
        ...(experimentId ? { experimentId } : {}),
        ...(method ? { method } : {}),
      },
      include: { _count: { select: { runs: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  findSweepById(spaceId: string, id: string) {
    return this.prisma.experimentSweep.findFirst({
      where: { id, spaceId },
      include: {
        runs: {
          where: { spaceId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  findExperimentInSpace(spaceId: string, experimentId: string) {
    return this.prisma.experiment.findFirst({
      where: { id: experimentId, spaceId, deletedAt: null },
      select: { id: true },
    });
  }

  /**
   * Acquires an exclusive PostgreSQL row lock (`SELECT ... FOR UPDATE`) on the
   * sweep before reading existing trials and inserting the new trial run,
   * eliminating duplicate trials and `maxTrials` race conditions under parallel GPU `/ask`.
   */
  async allocateSweepTrialAtomically<TResult>(
    spaceId: string,
    sweepId: string,
    allocator: (
      sweep: NonNullable<
        Awaited<ReturnType<GovernanceRepository['findSweepById']>>
      >,
      tx: Prisma.TransactionClient,
    ) => Promise<TResult>,
  ): Promise<TResult | null> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM experiment_sweeps
        WHERE id = ${sweepId}::uuid AND space_id = ${spaceId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) return null;

      const sweep = await tx.experimentSweep.findFirst({
        where: { id: sweepId, spaceId },
        include: {
          runs: {
            where: { spaceId, deletedAt: null },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      if (!sweep) return null;
      return allocator(sweep, tx);
    });
  }

  createSweep(data: Prisma.ExperimentSweepUncheckedCreateInput) {
    return this.prisma.experimentSweep.create({ data });
  }

  updateSweep(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentSweepUncheckedUpdateInput,
  ) {
    return this.prisma.experimentSweep.updateMany({
      where: { id, spaceId },
      data,
    });
  }

  deleteSweep(spaceId: string, id: string) {
    return this.prisma.experimentSweep.deleteMany({ where: { id, spaceId } });
  }

  listCapsules(spaceId: string, runId?: string) {
    return this.prisma.experimentCapsule.findMany({
      where: { spaceId, ...(runId ? { runId } : {}) },
      orderBy: { createdAt: 'desc' },
    });
  }

  findCapsuleById(spaceId: string, id: string) {
    return this.prisma.experimentCapsule.findFirst({
      where: { id, spaceId },
    });
  }

  createCapsule(data: Prisma.ExperimentCapsuleUncheckedCreateInput) {
    return this.prisma.experimentCapsule.create({ data });
  }

  updateCapsule(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentCapsuleUncheckedUpdateInput,
  ) {
    return this.prisma.experimentCapsule.updateMany({
      where: { id, spaceId },
      data,
    });
  }

  deleteCapsule(spaceId: string, id: string) {
    return this.prisma.experimentCapsule.deleteMany({ where: { id, spaceId } });
  }

  listTokens(spaceId: string) {
    return this.prisma.experimentToken.findMany({
      where: { spaceId, revokedAt: null },
      select: {
        id: true,
        spaceId: true,
        name: true,
        prefix: true,
        createdById: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  createToken(data: Prisma.ExperimentTokenUncheckedCreateInput) {
    return this.prisma.experimentToken.create({ data });
  }

  private isTokenActive(token: ExperimentToken): boolean {
    if (token.revokedAt) return false;
    if (!token.expiresAt) return true;
    const expiresMs =
      token.expiresAt instanceof Date
        ? token.expiresAt.getTime()
        : new Date(token.expiresAt).getTime();
    return expiresMs > Date.now();
  }

  async findActiveTokenByHash(tokenHash: string) {
    const cacheKey = EXPERIMENTS_REDIS_KEYS.token(tokenHash);
    if (this.redisCache) {
      let redisToken: ExperimentToken | null | undefined;
      try {
        redisToken = await this.redisCache.get<ExperimentToken>(cacheKey);
      } catch (_err) {
        // Fallback to L1/DB when Redis read fails
      }
      if (redisToken) {
        if (this.isTokenActive(redisToken)) {
          return redisToken;
        }
        try {
          await this.redisCache.del(cacheKey);
        } catch (_err) {
          // Best-effort stale token delete
        }
      }
    } else {
      const cached = this.tokenCache.get(tokenHash);
      if (cached) {
        if (this.isTokenActive(cached)) {
          return cached;
        }
        this.tokenCache.delete(tokenHash);
      }
    }

    const found = await this.prisma.experimentToken.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (found) {
      // L1 is only consulted when Redis is absent; skip it otherwise.
      if (!this.redisCache) {
        this.tokenCache.set(tokenHash, found);
      }
      if (this.redisCache) {
        try {
          await this.redisCache.set(
            cacheKey,
            found,
            EXPERIMENTS_REDIS_KEYS.tokenTtlSeconds,
          );
        } catch (_err) {
          // Best-effort Redis cache write
        }
      }
    }
    return found;
  }

  async touchTokenLastUsed(id: string) {
    const touchedKey = EXPERIMENTS_REDIS_KEYS.tokenTouched(id);
    if (this.redisCache) {
      try {
        const touched = await this.redisCache.get<number>(touchedKey);
        if (touched !== null && touched !== undefined) {
          return null;
        }
        await this.redisCache.set(
          touchedKey,
          Date.now(),
          EXPERIMENTS_REDIS_KEYS.tokenTouchedTtlSeconds,
        );
      } catch (_err) {
        if (this.lastTouchedAt.has(id)) {
          return null;
        }
      }
    } else if (this.lastTouchedAt.has(id)) {
      return null;
    }

    this.lastTouchedAt.set(id, Date.now());
    try {
      return await this.prisma.experimentToken.updateMany({
        where: { id, revokedAt: null },
        data: { lastUsedAt: new Date() },
      });
    } catch (err: unknown) {
      // Roll back throttle markers so a failed write is retried on next use.
      this.lastTouchedAt.delete(id);
      if (this.redisCache) {
        await this.redisCache.del(touchedKey).catch(() => undefined);
      }
      throw err;
    }
  }

  async revokeToken(spaceId: string, id: string) {
    const existing =
      typeof this.prisma.experimentToken.findFirst === 'function'
        ? await this.prisma.experimentToken.findFirst({
            where: { id, spaceId },
            select: { tokenHash: true },
          })
        : null;

    const res = await this.prisma.experimentToken.updateMany({
      where: { id, spaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    const hashesToEvict = new Set<string>();
    if (existing?.tokenHash) {
      hashesToEvict.add(existing.tokenHash);
    }
    for (const [hash, entry] of this.tokenCache.entries()) {
      if (entry.id === id) {
        hashesToEvict.add(hash);
        this.tokenCache.delete(hash);
      }
    }
    this.lastTouchedAt.delete(id);

    if (this.redisCache) {
      try {
        await Promise.all([
          this.redisCache.del(EXPERIMENTS_REDIS_KEYS.tokenTouched(id)),
          ...Array.from(hashesToEvict, (hash) =>
            this.redisCache!.del(EXPERIMENTS_REDIS_KEYS.token(hash)),
          ),
        ]);
      } catch (_err) {
        // Best-effort Redis eviction
      }
    }

    return res;
  }
}

import { Injectable } from '@nestjs/common';
import type { ExperimentToken, Prisma } from '@prisma/client';
import { LRUCache } from 'lru-cache';
import { PrismaService } from '@/core';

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

  constructor(private readonly prisma: PrismaService) {}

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

  listSweeps(spaceId: string, experimentId?: string) {
    return this.prisma.experimentSweep.findMany({
      where: { spaceId, ...(experimentId ? { experimentId } : {}) },
      include: { _count: { select: { runs: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  findSweepById(spaceId: string, id: string) {
    return this.prisma.experimentSweep.findFirst({
      where: { id, spaceId },
      include: {
        runs: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
      },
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
          runs: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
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

  async findActiveTokenByHash(tokenHash: string) {
    const cached = this.tokenCache.get(tokenHash);
    if (cached) {
      if (!cached.expiresAt || cached.expiresAt.getTime() > Date.now()) {
        return cached;
      }
      this.tokenCache.delete(tokenHash);
    }

    const found = await this.prisma.experimentToken.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (found) {
      this.tokenCache.set(tokenHash, found);
    }
    return found;
  }

  touchTokenLastUsed(id: string) {
    if (this.lastTouchedAt.has(id)) {
      return Promise.resolve(null);
    }
    this.lastTouchedAt.set(id, Date.now());
    return this.prisma.experimentToken.update({
      where: { id },
      data: { lastUsedAt: new Date() },
    });
  }

  async revokeToken(spaceId: string, id: string) {
    for (const [hash, entry] of this.tokenCache.entries()) {
      if (entry.id === id) {
        this.tokenCache.delete(hash);
      }
    }
    this.lastTouchedAt.delete(id);
    return this.prisma.experimentToken.updateMany({
      where: { id, spaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

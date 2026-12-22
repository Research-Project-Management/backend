import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import {
  computeAuditChainHash,
  verifyAuditHashChain,
} from './domain/rocrate-attestation.domain';

@Injectable()
export class ExperimentAuditRepository {
  constructor(private readonly prisma: PrismaService) {}

  async appendChainedEntry(params: {
    spaceId: string;
    entityType: 'experiment' | 'run' | 'capsule' | 'sweep';
    entityId: string;
    actorId: string;
    action: string;
    details?: Record<string, unknown>;
  }) {
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$executeRaw === 'function') {
        // pg_advisory_xact_lock returns PostgreSQL's `void` type. Use
        // executeRaw so Prisma does not try to deserialize that result.
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtext(${params.spaceId}))
        `;
      }
      const latest = await tx.experimentAuditLog.findFirst({
        where: { spaceId: params.spaceId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      const prevHash = latest?.entryHash ?? 'GENESIS';
      const now = new Date();
      const details = params.details ?? {};
      const entryHash = computeAuditChainHash({
        prevHash,
        spaceId: params.spaceId,
        entityType: params.entityType,
        entityId: params.entityId,
        actorId: params.actorId,
        action: params.action,
        details,
        createdAtIso: now.toISOString(),
      });

      return tx.experimentAuditLog.create({
        data: {
          spaceId: params.spaceId,
          entityType: params.entityType,
          entityId: params.entityId,
          actorId: params.actorId,
          action: params.action,
          prevHash,
          entryHash,
          details: details as Prisma.InputJsonObject,
          createdAt: now,
        },
      });
    });
  }

  async listAndVerifySpaceChain(params: {
    spaceId: string;
    entityId?: string;
    limit?: number;
  }) {
    const rawLimit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.trunc(params.limit)
        : 50;
    const take = Math.min(200, Math.max(1, rawLimit));

    const pageSize = 1000;
    let skip = 0;
    let totalEntries = 0;
    let chainValid = true;
    let brokenAtIndex: number | null = null;
    let expectedPrevHash = 'GENESIS';
    const matchingRing: Array<
      Awaited<
        ReturnType<PrismaService['experimentAuditLog']['findMany']>
      >[number]
    > = [];

    while (true) {
      const batch = await this.prisma.experimentAuditLog.findMany({
        where: { spaceId: params.spaceId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
      });
      if (batch.length === 0) break;

      if (chainValid) {
        const verification = verifyAuditHashChain(
          batch.map((r, idx) => ({
            prevHash: idx === 0 && skip > 0 ? r.prevHash : r.prevHash,
            entryHash: r.entryHash,
            spaceId: r.spaceId,
            entityType: r.entityType,
            entityId: r.entityId,
            actorId: r.actorId,
            action: r.action,
            details: (r.details ?? {}) as Record<string, unknown>,
            createdAtIso: r.createdAt.toISOString(),
          })),
        );
        if (batch[0].prevHash !== expectedPrevHash) {
          chainValid = false;
          brokenAtIndex = totalEntries;
        } else if (!verification.valid && verification.brokenAtIndex !== null) {
          chainValid = false;
          brokenAtIndex = totalEntries + verification.brokenAtIndex;
        }
      }

      expectedPrevHash = batch[batch.length - 1].entryHash;
      totalEntries += batch.length;

      for (const row of batch) {
        if (!params.entityId || row.entityId === params.entityId) {
          matchingRing.push(row);
          if (matchingRing.length > take) {
            matchingRing.shift();
          }
        }
      }

      if (batch.length < pageSize) break;
      skip += pageSize;
    }

    return {
      items: matchingRing.reverse(),
      chainValid,
      brokenAtIndex,
      totalEntries,
    };
  }
}

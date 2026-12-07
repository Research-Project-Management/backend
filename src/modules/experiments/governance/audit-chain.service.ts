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
    const allOrdered = await this.prisma.experimentAuditLog.findMany({
      where: { spaceId: params.spaceId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 1000,
    });

    const verification = verifyAuditHashChain(
      allOrdered.map((r) => ({
        prevHash: r.prevHash,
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

    const filtered = params.entityId
      ? allOrdered.filter((r) => r.entityId === params.entityId)
      : allOrdered;

    const take = Math.min(200, Math.max(1, params.limit ?? 50));
    return {
      items: filtered.slice(-take).reverse(),
      chainValid: verification.valid,
      brokenAtIndex: verification.brokenAtIndex,
      totalEntries: allOrdered.length,
    };
  }
}

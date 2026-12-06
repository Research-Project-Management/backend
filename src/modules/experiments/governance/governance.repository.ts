import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';

@Injectable()
export class GovernanceRepository {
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

  findActiveTokenByHash(tokenHash: string) {
    return this.prisma.experimentToken.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
  }

  touchTokenLastUsed(id: string) {
    return this.prisma.experimentToken.update({
      where: { id },
      data: { lastUsedAt: new Date() },
    });
  }

  revokeToken(spaceId: string, id: string) {
    return this.prisma.experimentToken.updateMany({
      where: { id, spaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

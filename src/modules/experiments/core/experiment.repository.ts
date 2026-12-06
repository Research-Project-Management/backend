import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';

@Injectable()
export class ExperimentRepository {
  constructor(private readonly prisma: PrismaService) {}

  listBySpace(spaceId: string, includeDeleted = false) {
    return this.prisma.experiment.findMany({
      where: { spaceId, ...(includeDeleted ? {} : { deletedAt: null }) },
      include: { _count: { select: { runs: { where: { deletedAt: null } } } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  findById(spaceId: string, id: string) {
    return this.prisma.experiment.findFirst({
      where: { id, spaceId },
      include: { _count: { select: { runs: { where: { deletedAt: null } } } } },
    });
  }

  create(data: Prisma.ExperimentUncheckedCreateInput) {
    return this.prisma.experiment.create({ data });
  }

  update(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentUncheckedUpdateInput,
  ) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: null },
      data,
    });
  }

  softDelete(spaceId: string, id: string) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  restore(spaceId: string, id: string) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
  }
}

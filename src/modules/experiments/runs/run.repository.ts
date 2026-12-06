import { Injectable } from '@nestjs/common';
import type { Prisma, RunStatus } from '@prisma/client';
import { PrismaService } from '@/core';

export interface ListRunsQuery {
  spaceId: string;
  experimentId?: string;
  sweepId?: string;
  status?: RunStatus;
  search?: string;
  onlyStarred?: boolean;
  onlyTrashed?: boolean;
  limit?: number;
  offset?: number;
}

@Injectable()
export class RunRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListRunsQuery) {
    const where: Prisma.ExperimentRunWhereInput = {
      spaceId: query.spaceId,
      deletedAt: query.onlyTrashed ? { not: null } : null,
      ...(query.experimentId ? { experimentId: query.experimentId } : {}),
      ...(query.sweepId ? { sweepId: query.sweepId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.onlyStarred ? { isStarred: true } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { gitBranch: { contains: query.search, mode: 'insensitive' } },
              { device: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.experimentRun.findMany({
        where,
        include: {
          experiment: { select: { id: true, code: true, name: true } },
          artifacts: {
            select: {
              role: true,
              artifact: {
                select: { id: true, name: true, version: true, kind: true },
              },
            },
          },
          _count: { select: { artifacts: true, logs: true, metrics: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(500, Math.max(1, query.limit ?? 100)),
        skip: Math.max(0, query.offset ?? 0),
      }),
      this.prisma.experimentRun.count({ where }),
    ]);

    return { items, total };
  }

  findById(spaceId: string, id: string) {
    return this.prisma.experimentRun.findFirst({
      where: { id, spaceId },
      include: {
        experiment: { select: { id: true, code: true, name: true } },
        artifacts: { include: { artifact: true } },
      },
    });
  }

  findByIds(spaceId: string, ids: readonly string[]) {
    return this.prisma.experimentRun.findMany({
      where: { spaceId, id: { in: [...ids] }, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
  }

  create(data: Prisma.ExperimentRunUncheckedCreateInput) {
    return this.prisma.experimentRun.create({ data });
  }

  update(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentRunUncheckedUpdateInput,
  ) {
    return this.prisma.experimentRun.updateMany({
      where: { id, spaceId },
      data,
    });
  }

  hardDeleteTrashed(spaceId: string, id: string) {
    return this.prisma.experimentRun.deleteMany({
      where: { id, spaceId, deletedAt: { not: null } },
    });
  }

  clearBaselineInExperiment(spaceId: string, experimentId: string) {
    return this.prisma.experimentRun.updateMany({
      where: { spaceId, experimentId, isBaseline: true },
      data: { isBaseline: false },
    });
  }

  appendMetrics(points: Prisma.ExperimentMetricCreateManyInput[]) {
    if (points.length === 0) return Promise.resolve({ count: 0 });
    return this.prisma.experimentMetric.createMany({ data: points });
  }

  listMetrics(runId: string, key?: string) {
    return this.prisma.experimentMetric.findMany({
      where: { runId, ...(key ? { key } : {}) },
      orderBy: [{ key: 'asc' }, { step: 'asc' }],
    });
  }

  listMetricsForRuns(runIds: readonly string[], keys?: readonly string[]) {
    if (runIds.length === 0) return Promise.resolve([]);
    return this.prisma.experimentMetric.findMany({
      where: {
        runId: { in: [...runIds] },
        ...(keys && keys.length > 0 ? { key: { in: [...keys] } } : {}),
      },
      select: {
        runId: true,
        key: true,
        step: true,
        value: true,
      },
      orderBy: [{ step: 'asc' }, { key: 'asc' }],
    });
  }

  appendLogs(entries: Prisma.ExperimentLogCreateManyInput[]) {
    if (entries.length === 0) return Promise.resolve({ count: 0 });
    return this.prisma.experimentLog.createMany({ data: entries });
  }

  listLogs(runId: string, limit = 500) {
    return this.prisma.experimentLog.findMany({
      where: { runId },
      orderBy: { seq: 'asc' },
      take: limit,
    });
  }

  async getNextLogSeq(runId: string): Promise<number> {
    const last = await this.prisma.experimentLog.findFirst({
      where: { runId },
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    return (last?.seq ?? 0) + 1;
  }
}

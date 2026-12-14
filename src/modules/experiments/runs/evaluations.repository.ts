import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import type { EvaluationKind } from '../core/types/experiments.type';

@Injectable()
export class EvaluationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  appendMany(
    rows: Array<{
      spaceId: string;
      runId: string;
      kind: EvaluationKind;
      key: string;
      step: number;
      payload: Prisma.InputJsonObject;
    }>,
  ) {
    if (rows.length === 0) return Promise.resolve({ count: 0 });
    return this.prisma.experimentEvaluation.createMany({ data: rows });
  }

  listForRun(params: {
    spaceId: string;
    runId: string;
    kind?: string;
    key?: string;
    step?: number;
  }) {
    return this.prisma.experimentEvaluation.findMany({
      where: {
        spaceId: params.spaceId,
        runId: params.runId,
        ...(params.kind ? { kind: params.kind } : {}),
        ...(params.key ? { key: params.key } : {}),
        ...(typeof params.step === 'number' ? { step: params.step } : {}),
      },
      orderBy: [{ kind: 'asc' }, { key: 'asc' }, { step: 'asc' }],
      take: 200,
    });
  }

  findLatestSampleSet(spaceId: string, runId: string, key?: string) {
    return this.prisma.experimentEvaluation.findFirst({
      where: {
        spaceId,
        runId,
        kind: 'eval_samples',
        ...(key ? { key } : {}),
      },
      orderBy: [{ step: 'desc' }, { recordedAt: 'desc' }],
    });
  }

  upsertPageSync(input: {
    spaceId: string;
    experimentId: string | null;
    pageId: string;
    docId: string | null;
    artifactType?: 'table' | 'figure' | 'macros';
    targetPath: string;
    tableLabel: string;
    runIds: string[];
    metricKeys: string[];
    optionsJson: Prisma.InputJsonObject;
    contentHash: string;
    syncedById: string;
  }) {
    const artifactType = input.artifactType ?? 'table';
    return this.prisma.experimentPageSync.upsert({
      where: {
        spaceId_pageId_targetPath: {
          spaceId: input.spaceId,
          pageId: input.pageId,
          targetPath: input.targetPath,
        },
      },
      create: {
        spaceId: input.spaceId,
        experimentId: input.experimentId,
        pageId: input.pageId,
        docId: input.docId,
        artifactType,
        targetPath: input.targetPath,
        tableLabel: input.tableLabel,
        runIds: input.runIds,
        metricKeys: input.metricKeys,
        optionsJson: input.optionsJson,
        contentHash: input.contentHash,
        syncedById: input.syncedById,
        syncedAt: new Date(),
      },
      update: {
        experimentId: input.experimentId,
        docId: input.docId,
        artifactType,
        tableLabel: input.tableLabel,
        runIds: input.runIds,
        metricKeys: input.metricKeys,
        optionsJson: input.optionsJson,
        contentHash: input.contentHash,
        syncedById: input.syncedById,
        syncedAt: new Date(),
      },
    });
  }

  listPageSyncs(params: {
    spaceId: string;
    pageId?: string;
    experimentId?: string;
    runId?: string;
  }) {
    return this.prisma.experimentPageSync.findMany({
      where: {
        spaceId: params.spaceId,
        ...(params.pageId ? { pageId: params.pageId } : {}),
        ...(params.experimentId ? { experimentId: params.experimentId } : {}),
        ...(params.runId ? { runIds: { has: params.runId } } : {}),
      },
      orderBy: { syncedAt: 'desc' },
    });
  }
}

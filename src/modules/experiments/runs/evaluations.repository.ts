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
}

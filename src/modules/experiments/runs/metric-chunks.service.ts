import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import {
  extractM4PointsFromChunkHeaders,
  METRIC_CHUNK_CAPACITY,
  type MetricChunkHeader,
  type MetricChunkRecord,
  packMetricPointsIntoChunks,
  type ScalarStepPoint,
  unpackFullPointsFromChunks,
} from './domain/metric-chunks.domain';
import type { RawMetricRow, RawRunMetricPoint } from './run.repository';

@Injectable()
export class MetricChunksRepository {
  constructor(private readonly prisma: PrismaService) {}

  async appendChunkedMetrics(
    runId: string,
    points: ReadonlyArray<{ key: string; step: number; value: number }>,
  ): Promise<{ count: number; chunksWritten: number }> {
    if (points.length === 0) return { count: 0, chunksWritten: 0 };

    const byKey = new Map<string, ScalarStepPoint[]>();
    for (const pt of points) {
      if (!Number.isFinite(pt.step) || !Number.isFinite(pt.value)) continue;
      const list = byKey.get(pt.key) ?? [];
      list.push({ step: Math.trunc(pt.step), value: pt.value });
      byKey.set(pt.key, list);
    }
    if (byKey.size === 0) return { count: 0, chunksWritten: 0 };

    let chunksWritten = 0;
    let totalCount = 0;

    await this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`
          SELECT id
          FROM experiment_runs
          WHERE id = ${runId}::uuid
          FOR UPDATE
        `;
      }
      for (const [key, keyPoints] of byKey) {
        totalCount += keyPoints.length;
        const tailRow = await tx.experimentMetricChunk.findFirst({
          where: { runId, key },
          orderBy: { chunkIndex: 'desc' },
        });

        const existingTail: MetricChunkRecord | null = tailRow
          ? {
              key: tailRow.key,
              chunkIndex: tailRow.chunkIndex,
              pointCount: tailRow.pointCount,
              minStep: tailRow.minStep,
              maxStep: tailRow.maxStep,
              firstStep: tailRow.firstStep,
              firstVal: tailRow.firstVal,
              lastStep: tailRow.lastStep,
              lastVal: tailRow.lastVal,
              minStepAt: tailRow.minStepAt,
              minVal: tailRow.minVal,
              maxStepAt: tailRow.maxStepAt,
              maxVal: tailRow.maxVal,
              steps: tailRow.steps,
              values: tailRow.values,
            }
          : null;

        const packed = packMetricPointsIntoChunks({
          key,
          incoming: keyPoints,
          existingTail,
          capacity: METRIC_CHUNK_CAPACITY,
        });

        if (packed.updatedTail && tailRow) {
          const u = packed.updatedTail;
          await tx.experimentMetricChunk.update({
            where: { id: tailRow.id },
            data: {
              pointCount: u.pointCount,
              minStep: u.minStep,
              maxStep: u.maxStep,
              firstStep: u.firstStep,
              firstVal: u.firstVal,
              lastStep: u.lastStep,
              lastVal: u.lastVal,
              minStepAt: u.minStepAt,
              minVal: u.minVal,
              maxStepAt: u.maxStepAt,
              maxVal: u.maxVal,
              steps: [...u.steps],
              values: [...u.values],
            },
          });
          chunksWritten += 1;
        }

        if (packed.createdChunks.length > 0) {
          await tx.experimentMetricChunk.createMany({
            data: packed.createdChunks.map((c) => ({
              runId,
              key: c.key,
              chunkIndex: c.chunkIndex,
              pointCount: c.pointCount,
              minStep: c.minStep,
              maxStep: c.maxStep,
              firstStep: c.firstStep,
              firstVal: c.firstVal,
              lastStep: c.lastStep,
              lastVal: c.lastVal,
              minStepAt: c.minStepAt,
              minVal: c.minVal,
              maxStepAt: c.maxStepAt,
              maxVal: c.maxVal,
              steps: [...c.steps],
              values: [...c.values],
            })),
          });
          chunksWritten += packed.createdChunks.length;
        }
      }
    });

    return { count: totalCount, chunksWritten };
  }

  async listChunkedMetricsM4(
    runId: string,
    key?: string,
    maxPoints = 500,
  ): Promise<RawMetricRow[] | null> {
    const headers = await this.prisma.experimentMetricChunk.findMany({
      where: {
        runId,
        ...(key ? { key } : {}),
      },
      select: {
        key: true,
        chunkIndex: true,
        pointCount: true,
        minStep: true,
        maxStep: true,
        firstStep: true,
        firstVal: true,
        lastStep: true,
        lastVal: true,
        minStepAt: true,
        minVal: true,
        maxStepAt: true,
        maxVal: true,
        updatedAt: true,
      },
      orderBy: [{ key: 'asc' }, { chunkIndex: 'asc' }],
    });

    if (headers.length === 0) {
      return null;
    }

    const threshold = Math.max(40, Math.floor(maxPoints) * 4);
    const byKey = new Map<string, typeof headers>();
    for (const h of headers) {
      const list = byKey.get(h.key) ?? [];
      list.push(h);
      byKey.set(h.key, list);
    }

    const smallKeys: string[] = [];
    for (const [k, list] of byKey) {
      const totalPts = list.reduce((sum, item) => sum + item.pointCount, 0);
      if (totalPts <= threshold) {
        smallKeys.push(k);
      }
    }

    const fullChunksByKey = new Map<
      string,
      Array<{ chunkIndex: number; steps: number[]; values: number[] }>
    >();
    if (smallKeys.length > 0) {
      const fullRows = await this.prisma.experimentMetricChunk.findMany({
        where: { runId, key: { in: smallKeys } },
        select: { key: true, chunkIndex: true, steps: true, values: true },
        orderBy: [{ key: 'asc' }, { chunkIndex: 'asc' }],
      });
      for (const r of fullRows) {
        const list = fullChunksByKey.get(r.key) ?? [];
        list.push(r);
        fullChunksByKey.set(r.key, list);
      }
    }

    const out: RawMetricRow[] = [];
    for (const [k, list] of byKey) {
      const latestAt = list[list.length - 1]?.updatedAt ?? new Date();
      const fullChunks = fullChunksByKey.get(k);
      const pts: ScalarStepPoint[] = fullChunks
        ? unpackFullPointsFromChunks(fullChunks)
        : extractM4PointsFromChunkHeaders(list as MetricChunkHeader[]);

      for (const pt of pts) {
        out.push({
          id: `${runId}:${k}:${pt.step}`,
          runId,
          key: k,
          step: pt.step,
          value: pt.value,
          recordedAt: latestAt,
        });
      }
    }

    return out;
  }

  async listChunkedMetricsForRunsM4(
    runIds: readonly string[],
    keys?: readonly string[],
    maxPoints = 400,
  ): Promise<{ points: RawRunMetricPoint[]; coveredRunIds: Set<string> }> {
    if (runIds.length === 0) {
      return { points: [], coveredRunIds: new Set() };
    }

    const headers = await this.prisma.experimentMetricChunk.findMany({
      where: {
        runId: { in: [...runIds] },
        ...(keys && keys.length > 0 ? { key: { in: [...keys] } } : {}),
      },
      select: {
        runId: true,
        key: true,
        chunkIndex: true,
        pointCount: true,
        minStep: true,
        maxStep: true,
        firstStep: true,
        firstVal: true,
        lastStep: true,
        lastVal: true,
        minStepAt: true,
        minVal: true,
        maxStepAt: true,
        maxVal: true,
      },
      orderBy: [{ runId: 'asc' }, { key: 'asc' }, { chunkIndex: 'asc' }],
    });

    if (headers.length === 0) {
      return { points: [], coveredRunIds: new Set() };
    }

    const threshold = Math.max(40, Math.floor(maxPoints) * 4);
    const coveredRunIds = new Set<string>();
    const byPair = new Map<string, typeof headers>();

    for (const h of headers) {
      coveredRunIds.add(h.runId);
      const pairKey = `${h.runId}::${h.key}`;
      const list = byPair.get(pairKey) ?? [];
      list.push(h);
      byPair.set(pairKey, list);
    }

    const smallRunIds = new Set<string>();
    const smallKeys = new Set<string>();
    const smallPairs = new Set<string>();

    for (const [pairKey, list] of byPair) {
      const totalPts = list.reduce((acc, item) => acc + item.pointCount, 0);
      if (totalPts <= threshold) {
        smallPairs.add(pairKey);
        smallRunIds.add(list[0].runId);
        smallKeys.add(list[0].key);
      }
    }

    const fullByPair = new Map<
      string,
      Array<{ chunkIndex: number; steps: number[]; values: number[] }>
    >();
    if (smallPairs.size > 0) {
      const fullRows = await this.prisma.experimentMetricChunk.findMany({
        where: {
          runId: { in: [...smallRunIds] },
          key: { in: [...smallKeys] },
        },
        select: {
          runId: true,
          key: true,
          chunkIndex: true,
          steps: true,
          values: true,
        },
        orderBy: [{ chunkIndex: 'asc' }],
      });
      for (const r of fullRows) {
        const pairKey = `${r.runId}::${r.key}`;
        if (!smallPairs.has(pairKey)) continue;
        const list = fullByPair.get(pairKey) ?? [];
        list.push(r);
        fullByPair.set(pairKey, list);
      }
    }

    const out: RawRunMetricPoint[] = [];
    for (const [pairKey, list] of byPair) {
      const { runId, key } = list[0];
      const fullChunks = fullByPair.get(pairKey);
      const pts = fullChunks
        ? unpackFullPointsFromChunks(fullChunks)
        : extractM4PointsFromChunkHeaders(list as MetricChunkHeader[]);
      for (const pt of pts) {
        out.push({ runId, key, step: pt.step, value: pt.value });
      }
    }

    return { points: out, coveredRunIds };
  }

  async countTotalPointsForRun(runId: string): Promise<number> {
    const agg = await this.prisma.$queryRaw<
      Array<{ total: number }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(point_count), 0)::int AS total
      FROM experiment_metric_chunks
      WHERE run_id = ${runId}::uuid
    `);
    return agg[0]?.total ?? 0;
  }
}

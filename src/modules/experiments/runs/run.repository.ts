import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import type {
  ListLogsQuery,
  ListRunsQuery,
  RunSortField,
  SortDirection,
} from '../core/types/experiments.type';

export type { ListLogsQuery, ListRunsQuery, RunSortField, SortDirection };

export interface RawMetricRow {
  id: string;
  runId: string;
  key: string;
  step: number;
  value: number;
  recordedAt: Date;
}

export interface RawRunMetricPoint {
  runId: string;
  key: string;
  step: number;
  value: number;
}

@Injectable()
export class RunRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListRunsQuery) {
    const cleanTag = query.tag?.trim().toLowerCase();
    const cleanDevice = query.device?.trim();
    const stalledCutoff = new Date(Date.now() - 5 * 60_000);
    const andClauses: Prisma.ExperimentRunWhereInput[] = [];

    if (query.onlyBenchmarks) {
      andClauses.push({ OR: [{ isBaseline: true }, { isSota: true }] });
    }
    if (query.isStalled) {
      andClauses.push({
        status: 'running',
        OR: [
          { lastHeartbeatAt: { lt: stalledCutoff } },
          { lastHeartbeatAt: null, startedAt: { lt: stalledCutoff } },
        ],
      });
    }
    if (query.search) {
      andClauses.push({
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { gitBranch: { contains: query.search, mode: 'insensitive' } },
          { device: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.ExperimentRunWhereInput = {
      spaceId: query.spaceId,
      deletedAt: query.onlyTrashed ? { not: null } : null,
      ...(query.experimentId ? { experimentId: query.experimentId } : {}),
      ...(query.sweepId ? { sweepId: query.sweepId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(cleanDevice ? { device: cleanDevice } : {}),
      ...(cleanTag ? { tags: { has: cleanTag } } : {}),
      ...(query.onlyStarred ? { isStarred: true } : {}),
      ...(andClauses.length > 0 ? { AND: andClauses } : {}),
    };

    const sortField: RunSortField =
      query.sortBy === 'updatedAt' ||
      query.sortBy === 'durationMs' ||
      query.sortBy === 'name'
        ? query.sortBy
        : 'createdAt';
    const sortDir: SortDirection = query.sortDir === 'asc' ? 'asc' : 'desc';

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
        orderBy: { [sortField]: sortDir },
        take: Math.min(500, Math.max(1, query.limit ?? 100)),
        skip: Math.max(0, query.offset ?? 0),
      }),
      this.prisma.experimentRun.count({ where }),
    ]);

    return { items, total };
  }

  async findOrderedWithRelations(
    spaceId: string,
    orderedIds: readonly string[],
  ) {
    if (orderedIds.length === 0) return [];
    const rows = await this.prisma.experimentRun.findMany({
      where: { spaceId, id: { in: [...orderedIds] } },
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
        _count: {
          select: {
            artifacts: true,
            logs: true,
            metrics: true,
            metricChunks: true,
            evaluations: true,
          },
        },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return orderedIds
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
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

  listActiveByExperiment(spaceId: string, experimentId: string) {
    return this.prisma.experimentRun.findMany({
      where: { spaceId, experimentId, deletedAt: null, status: 'completed' },
      orderBy: { createdAt: 'desc' },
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

  touchHeartbeat(runId: string) {
    return this.prisma.experimentRun.updateMany({
      where: { id: runId },
      data: { lastHeartbeatAt: new Date() },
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

  /**
   * Two-stage VLDB M4 SQL pre-aggregation: bounds memory to <= 4 * buckets rows
   * per metric key inside PostgreSQL while preserving exact first/min/max/last spikes.
   */
  listMetricsM4(
    runId: string,
    key?: string,
    maxPoints = 500,
  ): Promise<RawMetricRow[]> {
    const threshold = Math.max(40, Math.floor(maxPoints) * 4);
    const buckets = Math.max(10, Math.floor(maxPoints) * 2);
    const keyClause = key ? Prisma.sql`AND key = ${key}` : Prisma.empty;
    const joinKeyClause = key ? Prisma.sql`AND m.key = ${key}` : Prisma.empty;

    return this.prisma.$queryRaw<RawMetricRow[]>(Prisma.sql`
      WITH bounds AS (
        SELECT
          key,
          MIN(step) AS min_step,
          MAX(step) AS max_step,
          COUNT(*)::int AS cnt
        FROM experiment_metrics
        WHERE run_id = ${runId}::uuid
          ${keyClause}
        GROUP BY key
      ),
      bucketed AS (
        SELECT
          m.id,
          m.run_id AS "runId",
          m.key,
          m.step,
          m.value,
          m.recorded_at AS "recordedAt",
          b.cnt,
          CASE
            WHEN b.cnt <= ${threshold}::int OR b.max_step <= b.min_step THEN m.step
            ELSE width_bucket(m.step::float8, b.min_step::float8, (b.max_step + 1)::float8, ${buckets}::int)
          END AS bucket
        FROM experiment_metrics m
        JOIN bounds b ON b.key = m.key
        WHERE m.run_id = ${runId}::uuid
          ${joinKeyClause}
      ),
      ranked AS (
        SELECT
          id,
          "runId",
          key,
          step,
          value,
          "recordedAt",
          cnt,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY step ASC) AS rn_first,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY step DESC) AS rn_last,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY value ASC, step ASC) AS rn_min,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY value DESC, step DESC) AS rn_max
        FROM bucketed
      )
      SELECT id, "runId", key, step, value, "recordedAt"
      FROM ranked
      WHERE cnt <= ${threshold}::int
         OR rn_first = 1
         OR rn_last = 1
         OR rn_min = 1
         OR rn_max = 1
      ORDER BY key ASC, step ASC
    `);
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

  listMetricsForRunsM4(
    runIds: readonly string[],
    keys?: readonly string[],
    maxPoints = 400,
  ): Promise<RawRunMetricPoint[]> {
    if (runIds.length === 0) return Promise.resolve([]);
    const threshold = Math.max(40, Math.floor(maxPoints) * 4);
    const buckets = Math.max(10, Math.floor(maxPoints) * 2);
    const runArray = [...runIds];
    const hasKeys = Boolean(keys && keys.length > 0);
    const keyArray = keys ? [...keys] : [];
    const keyClause = hasKeys
      ? Prisma.sql`AND key = ANY(${keyArray}::text[])`
      : Prisma.empty;
    const joinKeyClause = hasKeys
      ? Prisma.sql`AND m.key = ANY(${keyArray}::text[])`
      : Prisma.empty;

    return this.prisma.$queryRaw<RawRunMetricPoint[]>(Prisma.sql`
      WITH bounds AS (
        SELECT
          run_id,
          key,
          MIN(step) AS min_step,
          MAX(step) AS max_step,
          COUNT(*)::int AS cnt
        FROM experiment_metrics
        WHERE run_id = ANY(${runArray}::uuid[])
          ${keyClause}
        GROUP BY run_id, key
      ),
      bucketed AS (
        SELECT
          m.run_id AS "runId",
          m.key,
          m.step,
          m.value,
          b.cnt,
          CASE
            WHEN b.cnt <= ${threshold}::int OR b.max_step <= b.min_step THEN m.step
            ELSE width_bucket(m.step::float8, b.min_step::float8, (b.max_step + 1)::float8, ${buckets}::int)
          END AS bucket
        FROM experiment_metrics m
        JOIN bounds b ON b.run_id = m.run_id AND b.key = m.key
        WHERE m.run_id = ANY(${runArray}::uuid[])
          ${joinKeyClause}
      ),
      ranked AS (
        SELECT
          "runId",
          key,
          step,
          value,
          cnt,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY step ASC) AS rn_first,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY step DESC) AS rn_last,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY value ASC, step ASC) AS rn_min,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY value DESC, step DESC) AS rn_max
        FROM bucketed
      )
      SELECT "runId", key, step, value
      FROM ranked
      WHERE cnt <= ${threshold}::int
         OR rn_first = 1
         OR rn_last = 1
         OR rn_min = 1
         OR rn_max = 1
      ORDER BY step ASC, key ASC
    `);
  }

  appendLogs(entries: Prisma.ExperimentLogCreateManyInput[]) {
    if (entries.length === 0) return Promise.resolve({ count: 0 });
    return this.prisma.experimentLog.createMany({ data: entries });
  }

  async listLogs(runId: string, queryOrLimit?: number | ListLogsQuery) {
    const opts: ListLogsQuery =
      typeof queryOrLimit === 'number'
        ? { limit: queryOrLimit }
        : (queryOrLimit ?? {});
    const take = Math.min(2000, Math.max(1, opts.limit ?? 500));
    let minSeq = opts.afterSeq;

    if (minSeq === undefined && opts.afterId) {
      const anchor = await this.prisma.experimentLog.findFirst({
        where: { id: opts.afterId, runId },
        select: { seq: true },
      });
      if (anchor) minSeq = anchor.seq;
    }

    const cleanLevel = opts.level?.trim().toLowerCase();
    const cleanSearch = opts.search?.trim();

    return this.prisma.experimentLog.findMany({
      where: {
        runId,
        ...(cleanLevel && cleanLevel !== 'all'
          ? { level: { equals: cleanLevel, mode: 'insensitive' } }
          : {}),
        ...(cleanSearch
          ? { message: { contains: cleanSearch, mode: 'insensitive' } }
          : {}),
        ...(typeof minSeq === 'number' ? { seq: { gt: minSeq } } : {}),
      },
      orderBy: { seq: 'asc' },
      take,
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

  upsertManuscriptSync(input: {
    spaceId: string;
    experimentId: string | null;
    pageId: string;
    docId: string | null;
    artifactType?: 'table' | 'figure';
    targetPath: string;
    tableLabel: string;
    runIds: string[];
    metricKeys: string[];
    optionsJson: Prisma.InputJsonObject;
    contentHash: string;
    syncedById: string;
  }) {
    const artifactType = input.artifactType ?? 'table';
    return this.prisma.experimentManuscriptSync.upsert({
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

  listManuscriptSyncs(params: {
    spaceId: string;
    pageId?: string;
    experimentId?: string;
    runId?: string;
  }) {
    return this.prisma.experimentManuscriptSync.findMany({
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

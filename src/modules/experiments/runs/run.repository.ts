import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import type {
  KeysetSortField,
  ListLogsQuery,
  ListRunsQuery,
  RunSortField,
  SortDirection,
} from '../core/types/experiments.type';
import { DEFAULT_HEARTBEAT_STALE_MS } from '../core/types/experiments.type';
import {
  buildKeysetCursorWhere,
  buildStandardRunOrderBy,
} from './run-cursor.repository';

export type { ListLogsQuery, ListRunsQuery, RunSortField, SortDirection };
const RUN_DETAIL_INCLUDE = {
  experiment: { select: { id: true, code: true, name: true } },
  artifacts: { include: { artifact: true } },
} as const;

function asJsonRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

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
    const stalledCutoff = new Date(Date.now() - DEFAULT_HEARTBEAT_STALE_MS);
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

    const sortField: KeysetSortField =
      query.sortBy === 'updatedAt' ||
      query.sortBy === 'durationMs' ||
      query.sortBy === 'name'
        ? query.sortBy
        : 'createdAt';
    const sortDir: SortDirection = query.sortDir === 'asc' ? 'asc' : 'desc';
    const take = Math.min(500, Math.max(1, query.limit ?? 100));

    const decoded = query.decodedCursor;
    const skip =
      decoded?.mode === 'offset'
        ? decoded.offset
        : decoded?.mode === 'keyset'
          ? 0
          : Math.max(0, query.offset ?? 0);
    if (decoded?.mode === 'keyset') {
      andClauses.push(
        buildKeysetCursorWhere(
          sortField,
          sortDir,
          decoded.sortValue,
          decoded.id,
        ),
      );
    }

    const where: Prisma.ExperimentRunWhereInput = {
      spaceId: query.spaceId,
      deletedAt: query.onlyTrashed ? { not: null } : null,
      ...(!query.onlyTrashed ? { experiment: { deletedAt: null } } : {}),
      ...(query.experimentId ? { experimentId: query.experimentId } : {}),
      ...(query.sweepId ? { sweepId: query.sweepId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(cleanDevice ? { device: cleanDevice } : {}),
      ...(cleanTag ? { tags: { has: cleanTag } } : {}),
      ...(query.onlyStarred ? { isStarred: true } : {}),
      ...(query.onlyBaseline ? { isBaseline: true } : {}),
      ...(query.onlySota ? { isSota: true } : {}),
      ...(andClauses.length > 0 ? { AND: andClauses } : {}),
    };

    const orderBy = buildStandardRunOrderBy(sortField, sortDir);

    const [rows, total] = await Promise.all([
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
        orderBy,
        take: take + 1,
        skip,
      }),
      this.prisma.experimentRun.count({ where }),
    ]);

    const hasNextPage = rows.length > take;
    const items = hasNextPage ? rows.slice(0, take) : rows;
    return { items, total, hasNextPage, skip };
  }

  async findOrderedWithRelations(
    spaceId: string,
    orderedIds: readonly string[],
  ) {
    if (orderedIds.length === 0) return [];
    const rows = await this.prisma.experimentRun.findMany({
      where: {
        spaceId,
        id: { in: [...orderedIds] },
        deletedAt: null,
        experiment: { deletedAt: null },
      },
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
      where: {
        id,
        spaceId,
        deletedAt: null,
        experiment: { deletedAt: null },
      },
      include: RUN_DETAIL_INCLUDE,
    });
  }

  findByIdIncludingDeleted(spaceId: string, id: string) {
    return this.prisma.experimentRun.findFirst({
      where: { id, spaceId },
      include: RUN_DETAIL_INCLUDE,
    });
  }

  findByIds(spaceId: string, ids: readonly string[]) {
    return this.prisma.experimentRun.findMany({
      where: {
        spaceId,
        id: { in: [...ids] },
        deletedAt: null,
        experiment: { deletedAt: null },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  findExperimentInSpace(spaceId: string, experimentId: string) {
    return this.prisma.experiment.findFirst({
      where: { id: experimentId, spaceId, deletedAt: null },
      select: { id: true },
    });
  }

  findSweepInSpace(spaceId: string, sweepId: string) {
    return this.prisma.experimentSweep.findFirst({
      where: {
        id: sweepId,
        spaceId,
        experiment: { deletedAt: null },
      },
      select: { id: true, experimentId: true },
    });
  }

  findProtocolInSpace(spaceId: string, protocolId: string) {
    return this.prisma.experimentProtocol.findFirst({
      where: { id: protocolId, spaceId, deletedAt: null },
      select: { id: true },
    });
  }

  listActiveByExperiment(spaceId: string, experimentId: string) {
    return this.prisma.experimentRun.findMany({
      where: {
        spaceId,
        experimentId,
        deletedAt: null,
        experiment: { deletedAt: null },
        status: 'completed',
      },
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
      where: { spaceId, experimentId, isBaseline: true, isFrozen: false },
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
        SELECT key, MIN(step) AS min_step, MAX(step) AS max_step, COUNT(*)::int AS cnt
        FROM experiment_metrics
        WHERE run_id = ${runId}::uuid ${keyClause}
        GROUP BY key
      ),
      bucketed AS (
        SELECT
          m.id, m.run_id AS "runId", m.key, m.step, m.value, m.recorded_at AS "recordedAt", b.cnt,
          CASE
            WHEN b.cnt <= ${threshold}::int OR b.max_step <= b.min_step THEN m.step
            ELSE width_bucket(m.step::float8, b.min_step::float8, (b.max_step + 1)::float8, ${buckets}::int)
          END AS bucket
        FROM experiment_metrics m
        JOIN bounds b ON b.key = m.key
        WHERE m.run_id = ${runId}::uuid ${joinKeyClause}
      ),
      ranked AS (
        SELECT
          id, "runId", key, step, value, "recordedAt", cnt,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY step ASC) AS rn_first,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY step DESC) AS rn_last,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY value ASC, step ASC) AS rn_min,
          ROW_NUMBER() OVER (PARTITION BY key, bucket ORDER BY value DESC, step DESC) AS rn_max
        FROM bucketed
      )
      SELECT id, "runId", key, step, value, "recordedAt"
      FROM ranked
      WHERE cnt <= ${threshold}::int OR rn_first = 1 OR rn_last = 1 OR rn_min = 1 OR rn_max = 1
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
        SELECT run_id, key, MIN(step) AS min_step, MAX(step) AS max_step, COUNT(*)::int AS cnt
        FROM experiment_metrics
        WHERE run_id = ANY(${runArray}::uuid[]) ${keyClause}
        GROUP BY run_id, key
      ),
      bucketed AS (
        SELECT
          m.run_id AS "runId", m.key, m.step, m.value, b.cnt,
          CASE
            WHEN b.cnt <= ${threshold}::int OR b.max_step <= b.min_step THEN m.step
            ELSE width_bucket(m.step::float8, b.min_step::float8, (b.max_step + 1)::float8, ${buckets}::int)
          END AS bucket
        FROM experiment_metrics m
        JOIN bounds b ON b.run_id = m.run_id AND b.key = m.key
        WHERE m.run_id = ANY(${runArray}::uuid[]) ${joinKeyClause}
      ),
      ranked AS (
        SELECT
          "runId", key, step, value, cnt,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY step ASC) AS rn_first,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY step DESC) AS rn_last,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY value ASC, step ASC) AS rn_min,
          ROW_NUMBER() OVER (PARTITION BY "runId", key, bucket ORDER BY value DESC, step DESC) AS rn_max
        FROM bucketed
      )
      SELECT "runId", key, step, value
      FROM ranked
      WHERE cnt <= ${threshold}::int OR rn_first = 1 OR rn_last = 1 OR rn_min = 1 OR rn_max = 1
      ORDER BY step ASC, key ASC
    `);
  }

  appendLogs(entries: Prisma.ExperimentLogCreateManyInput[]) {
    if (entries.length === 0) return Promise.resolve({ count: 0 });
    return this.prisma.experimentLog.createMany({ data: entries });
  }

  async appendLogsAtomically(
    runId: string,
    entries: ReadonlyArray<{ level: string; message: string }>,
  ) {
    if (entries.length === 0) {
      return {
        count: 0,
        rows: [] as Array<{ seq: number; level: string; message: string }>,
      };
    }
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM experiment_runs WHERE id = ${runId}::uuid FOR UPDATE`;
      }
      const last = await tx.experimentLog.findFirst({
        where: { runId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
      });
      const startSeq = (last?.seq ?? 0) + 1;
      const rows = entries.map((e, idx) => ({
        runId,
        seq: startSeq + idx,
        level: e.level,
        message: e.message,
      }));
      const res = await tx.experimentLog.createMany({ data: rows });
      return { count: res.count, rows };
    });
  }

  async mergeJsonFieldsAtomically(
    spaceId: string,
    runId: string,
    patch: {
      hyperparameters?: Record<string, string | number | boolean | null>;
      summaryMetrics?: Record<string, number>;
      systemMetadata?: Record<string, unknown>;
      tags?: readonly string[];
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM experiment_runs WHERE id = ${runId}::uuid AND space_id = ${spaceId}::uuid FOR UPDATE`;
      }
      const current = await tx.experimentRun.findFirst({
        where: { id: runId, spaceId, deletedAt: null },
        select: {
          id: true,
          isFrozen: true,
          name: true,
          hyperparameters: true,
          summaryMetrics: true,
          systemMetadata: true,
        },
      });
      if (!current) return null;
      return tx.experimentRun.update({
        where: { id: runId },
        data: {
          ...(patch.hyperparameters
            ? {
                hyperparameters: {
                  ...asJsonRecord(current.hyperparameters),
                  ...patch.hyperparameters,
                } as Prisma.InputJsonObject,
              }
            : {}),
          ...(patch.summaryMetrics
            ? {
                summaryMetrics: {
                  ...asJsonRecord(current.summaryMetrics),
                  ...patch.summaryMetrics,
                } as Prisma.InputJsonObject,
              }
            : {}),
          ...(patch.systemMetadata
            ? {
                systemMetadata: {
                  ...asJsonRecord(current.systemMetadata),
                  ...patch.systemMetadata,
                } as Prisma.InputJsonObject,
              }
            : {}),
          ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
          lastHeartbeatAt: new Date(),
        },
        include: RUN_DETAIL_INCLUDE,
      });
    });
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
}

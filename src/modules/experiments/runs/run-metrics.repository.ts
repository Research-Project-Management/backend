import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import type { RawMetricRow, RawRunMetricPoint } from './run-metric.types';

@Injectable()
export class RunMetricsRepository {
  constructor(private readonly prisma: PrismaService) {}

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
}

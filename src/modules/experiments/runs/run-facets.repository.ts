import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import { DEFAULT_HEARTBEAT_STALE_MS } from '../core/types/experiments.type';

const STALLED_HEARTBEAT_MS = DEFAULT_HEARTBEAT_STALE_MS;

interface RawFacetsRow {
  all_count: number | bigint | null;
  starred_count: number | bigint | null;
  benchmarks_count: number | bigint | null;
  trash_count: number | bigint | null;
  stalled_count: number | bigint | null;
  devices: string[] | null;
  tags: string[] | null;
  metric_keys: string[] | null;
  param_keys: string[] | null;
}

function normalizeFacetList(
  values: readonly string[] | null | undefined,
  sortWithLocale = false,
): string[] {
  if (!values || values.length === 0) return [];
  const deduped = new Set<string>();
  for (const raw of values) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed) deduped.add(trimmed);
  }
  const out = Array.from(deduped);
  return sortWithLocale ? out.sort((a, b) => a.localeCompare(b)) : out;
}

@Injectable()
export class RunFacetsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Single-Pass Query Consolidation (9 SQL round-trips -> 1 parameterized CTE query).
   * Materializes space runs once via `scoped_runs` + `active_runs` CTEs and
   * aggregates conditional counts + distinct facet arrays in 1 DB pool checkout.
   */
  async getFacets(spaceId: string, experimentId?: string) {
    const stalledCutoff = new Date(Date.now() - STALLED_HEARTBEAT_MS);
    const expClause = experimentId
      ? Prisma.sql`AND r.experiment_id = ${experimentId}::uuid`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<RawFacetsRow[]>(Prisma.sql`
      WITH scoped_runs AS (
        SELECT
          r.deleted_at,
          (e.id IS NOT NULL AND e.deleted_at IS NULL) AS exp_active,
          r.is_starred,
          r.is_baseline,
          r.is_sota,
          r.status::text AS status,
          r.last_heartbeat_at,
          r.started_at,
          r.device,
          r.tags,
          r.summary_metrics,
          r.hyperparameters
        FROM experiment_runs r
        LEFT JOIN experiments e ON e.id = r.experiment_id
        WHERE r.space_id = ${spaceId}::uuid
          ${expClause}
      ),
      active_runs AS (
        SELECT
          device,
          tags,
          summary_metrics,
          hyperparameters
        FROM scoped_runs
        WHERE deleted_at IS NULL
          AND exp_active = TRUE
      ),
      counts_agg AS (
        SELECT
          COUNT(*) FILTER (WHERE deleted_at IS NULL AND exp_active = TRUE)::int AS all_count,
          COUNT(*) FILTER (WHERE deleted_at IS NULL AND exp_active = TRUE AND is_starred = TRUE)::int AS starred_count,
          COUNT(*) FILTER (WHERE deleted_at IS NULL AND exp_active = TRUE AND (is_baseline = TRUE OR is_sota = TRUE))::int AS benchmarks_count,
          COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trash_count,
          COUNT(*) FILTER (
            WHERE deleted_at IS NULL
              AND exp_active = TRUE
              AND status = 'running'
              AND (
                last_heartbeat_at < ${stalledCutoff}
                OR (last_heartbeat_at IS NULL AND started_at < ${stalledCutoff})
              )
          )::int AS stalled_count
        FROM scoped_runs
      )
      SELECT
        c.all_count,
        c.starred_count,
        c.benchmarks_count,
        c.trash_count,
        c.stalled_count,
        ARRAY(
          SELECT DISTINCT BTRIM(a.device) AS device
          FROM active_runs a
          WHERE a.device IS NOT NULL AND BTRIM(a.device) <> ''
          ORDER BY device ASC
        ) AS devices,
        ARRAY(
          SELECT DISTINCT BTRIM(t.tag) AS tag
          FROM active_runs a
          CROSS JOIN LATERAL unnest(a.tags) AS t(tag)
          WHERE BTRIM(t.tag) <> ''
          ORDER BY tag ASC
        ) AS tags,
        ARRAY(
          SELECT DISTINCT k.key AS key
          FROM active_runs a
          CROSS JOIN LATERAL jsonb_object_keys(a.summary_metrics) AS k(key)
          WHERE jsonb_typeof(a.summary_metrics) = 'object'
          ORDER BY key ASC
          LIMIT 200
        ) AS metric_keys,
        ARRAY(
          SELECT DISTINCT k.key AS key
          FROM active_runs a
          CROSS JOIN LATERAL jsonb_object_keys(a.hyperparameters) AS k(key)
          WHERE jsonb_typeof(a.hyperparameters) = 'object'
          ORDER BY key ASC
          LIMIT 200
        ) AS param_keys
      FROM counts_agg c
    `);

    const row = rows[0];

    return {
      counts: {
        all: Number(row?.all_count ?? 0),
        starred: Number(row?.starred_count ?? 0),
        benchmarks: Number(row?.benchmarks_count ?? 0),
        trash: Number(row?.trash_count ?? 0),
        stalled: Number(row?.stalled_count ?? 0),
      },
      devices: normalizeFacetList(row?.devices, true),
      tags: normalizeFacetList(row?.tags),
      metricKeys: normalizeFacetList(row?.metric_keys),
      paramKeys: normalizeFacetList(row?.param_keys),
    };
  }

  async getRunsImpact(spaceId: string, runIds: readonly string[]) {
    const cleanIds = Array.from(new Set(runIds.filter(Boolean)));
    if (cleanIds.length === 0) {
      return {
        runCount: 0,
        capsuleCount: 0,
        pageSyncCount: 0,
        affectedPaths: [] as string[],
      };
    }

    const [capsuleCount, syncs] = await Promise.all([
      this.prisma.experimentCapsule.count({
        where: { spaceId, runId: { in: cleanIds } },
      }),
      this.prisma.experimentPageSync.findMany({
        where: { spaceId, runIds: { hasSome: cleanIds } },
        select: { targetPath: true },
      }),
    ]);

    return {
      runCount: cleanIds.length,
      capsuleCount,
      pageSyncCount: syncs.length,
      affectedPaths: Array.from(new Set(syncs.map((s) => s.targetPath))),
    };
  }

  async emptyTrash(spaceId: string) {
    return this.prisma.$transaction(async (tx) => {
      const deletedRuns = await tx.experimentRun.deleteMany({
        where: { spaceId, deletedAt: { not: null }, isFrozen: false },
      });

      const trashedGroups = await tx.experiment.findMany({
        where: {
          spaceId,
          deletedAt: { not: null },
          runs: { none: { isFrozen: true } },
        },
        select: { id: true },
      });
      const groupIds = trashedGroups.map((g) => g.id);

      let cascadedRunCount = 0;
      let deletedGroupsCount = 0;
      if (groupIds.length > 0) {
        const deletedChildRuns = await tx.experimentRun.deleteMany({
          where: { spaceId, experimentId: { in: groupIds }, isFrozen: false },
        });
        cascadedRunCount = deletedChildRuns.count;
        const deletedGroups = await tx.experiment.deleteMany({
          where: { id: { in: groupIds }, spaceId, deletedAt: { not: null } },
        });
        deletedGroupsCount = deletedGroups.count;
      }

      return {
        deletedRuns: deletedRuns.count + cascadedRunCount,
        deletedGroups: deletedGroupsCount,
      };
    });
  }
}

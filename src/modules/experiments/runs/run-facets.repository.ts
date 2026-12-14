import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import { DEFAULT_HEARTBEAT_STALE_MS } from '../core/types/experiments.type';

const STALLED_HEARTBEAT_MS = DEFAULT_HEARTBEAT_STALE_MS;

@Injectable()
export class RunFacetsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getFacets(spaceId: string, experimentId?: string) {
    const stalledCutoff = new Date(Date.now() - STALLED_HEARTBEAT_MS);
    const activeScope: Prisma.ExperimentRunWhereInput = {
      spaceId,
      deletedAt: null,
      experiment: { deletedAt: null },
      ...(experimentId ? { experimentId } : {}),
    };

    const expClause = experimentId
      ? Prisma.sql`AND experiment_id = ${experimentId}::uuid`
      : Prisma.empty;

    const [
      allCount,
      starredCount,
      benchmarksCount,
      trashCount,
      stalledCount,
      deviceRows,
      tagRows,
      metricKeyRows,
      paramKeyRows,
    ] = await Promise.all([
      this.prisma.experimentRun.count({ where: activeScope }),
      this.prisma.experimentRun.count({
        where: { ...activeScope, isStarred: true },
      }),
      this.prisma.experimentRun.count({
        where: {
          ...activeScope,
          OR: [{ isBaseline: true }, { isSota: true }],
        },
      }),
      this.prisma.experimentRun.count({
        where: {
          spaceId,
          deletedAt: { not: null },
          ...(experimentId ? { experimentId } : {}),
        },
      }),
      this.prisma.experimentRun.count({
        where: {
          ...activeScope,
          status: 'running',
          OR: [
            { lastHeartbeatAt: { lt: stalledCutoff } },
            { lastHeartbeatAt: null, startedAt: { lt: stalledCutoff } },
          ],
        },
      }),
      this.prisma.experimentRun.findMany({
        where: { ...activeScope, device: { not: null } },
        distinct: ['device'],
        select: { device: true },
      }),
      this.prisma.$queryRaw<Array<{ tag: string }>>(Prisma.sql`
        SELECT DISTINCT unnest(r.tags) AS tag
        FROM experiment_runs r
        INNER JOIN experiments e ON e.id = r.experiment_id
        WHERE r.space_id = ${spaceId}::uuid
          AND r.deleted_at IS NULL
          AND e.deleted_at IS NULL
          ${expClause}
        ORDER BY tag ASC
      `),
      this.prisma.$queryRaw<Array<{ key: string }>>(Prisma.sql`
        SELECT DISTINCT jsonb_object_keys(r.summary_metrics) AS key
        FROM experiment_runs r
        INNER JOIN experiments e ON e.id = r.experiment_id
        WHERE r.space_id = ${spaceId}::uuid
          AND r.deleted_at IS NULL
          AND e.deleted_at IS NULL
          ${expClause}
          AND jsonb_typeof(r.summary_metrics) = 'object'
        ORDER BY key ASC
        LIMIT 200
      `),
      this.prisma.$queryRaw<Array<{ key: string }>>(Prisma.sql`
        SELECT DISTINCT jsonb_object_keys(r.hyperparameters) AS key
        FROM experiment_runs r
        INNER JOIN experiments e ON e.id = r.experiment_id
        WHERE r.space_id = ${spaceId}::uuid
          AND r.deleted_at IS NULL
          AND e.deleted_at IS NULL
          ${expClause}
          AND jsonb_typeof(r.hyperparameters) = 'object'
        ORDER BY key ASC
        LIMIT 200
      `),
    ]);

    const devices = deviceRows
      .map((r) => r.device?.trim())
      .filter((d): d is string => Boolean(d))
      .sort((a, b) => a.localeCompare(b));

    const tags = tagRows
      .map((r) => r.tag?.trim())
      .filter((t): t is string => Boolean(t));

    const metricKeys = metricKeyRows
      .map((r) => r.key?.trim())
      .filter((k): k is string => Boolean(k));

    const paramKeys = paramKeyRows
      .map((r) => r.key?.trim())
      .filter((k): k is string => Boolean(k));

    return {
      counts: {
        all: allCount,
        starred: starredCount,
        benchmarks: benchmarksCount,
        trash: trashCount,
        stalled: stalledCount,
      },
      devices,
      tags,
      metricKeys,
      paramKeys,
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

import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import { downsampleByMetricKey } from './domain/lttb.domain';
import { buildRunMetricsMatrix } from './domain/metrics-matrix.domain';
import { normalizeRunTags, resolveRunLifecycle } from './domain/run.domain';
import { MetricChunksRepository } from './metric-chunks.service';
import { RunFacetsRepository } from './run-facets.repository';
import type { CreateRunInput, UpdateRunInput } from './run-inputs.type';
import {
  assertRunNotFrozen,
  buildRunUpdatePatch,
  enrichRunHealth,
} from './run-mutation.service';
import { RunQueryRepository } from './run-query.service';
import {
  type ListLogsQuery,
  type ListRunsQuery,
  RunRepository,
} from './run.repository';

export type { CreateRunInput, UpdateRunInput };

@Injectable()
export class RunService {
  constructor(
    private readonly repo: RunRepository,
    @Optional()
    private readonly facetsRepo?: RunFacetsRepository,
    @Optional()
    private readonly runQueryRepo?: RunQueryRepository,
    @Optional()
    private readonly metricChunksRepo?: MetricChunksRepository,
    @Optional()
    private readonly events?: EventEmitter2,
  ) {}

  async list(query: ListRunsQuery) {
    if (
      this.runQueryRepo &&
      typeof this.repo.findOrderedWithRelations === 'function' &&
      this.runQueryRepo.needsAdvancedSql(query)
    ) {
      const matched = await this.runQueryRepo.findMatchingRunIds(query);
      const items = await this.repo.findOrderedWithRelations(
        query.spaceId,
        matched.ids,
      );
      return {
        items: items.map(enrichRunHealth),
        total: matched.total,
      };
    }

    const res = await this.repo.list(query);
    return {
      items: res.items.map(enrichRunHealth),
      total: res.total,
    };
  }

  async getFacets(spaceId: string, experimentId?: string) {
    if (!this.facetsRepo) {
      return {
        counts: { all: 0, starred: 0, benchmarks: 0, trash: 0, stalled: 0 },
        devices: [],
        tags: [],
      };
    }
    return this.facetsRepo.getFacets(spaceId, experimentId);
  }

  async getImpact(spaceId: string, runIds: readonly string[]) {
    if (!this.facetsRepo) {
      return {
        runCount: runIds.length,
        capsuleCount: 0,
        pageSyncCount: 0,
        affectedPaths: [],
      };
    }
    return this.facetsRepo.getRunsImpact(spaceId, runIds);
  }

  async emptyTrash(spaceId: string) {
    if (!this.facetsRepo) {
      return { deletedRuns: 0, deletedGroups: 0 };
    }
    const res = await this.facetsRepo.emptyTrash(spaceId);
    if (res.deletedRuns > 0 || res.deletedGroups > 0) {
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_DELETED, {
        spaceId,
        action: 'trash_emptied',
        permanent: true,
        deletedRuns: res.deletedRuns,
        deletedGroups: res.deletedGroups,
      });
    }
    return res;
  }

  async getById(spaceId: string, id: string) {
    const run = await this.repo.findById(spaceId, id);
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    return enrichRunHealth(run);
  }

  async create(input: CreateRunInput) {
    const now = new Date();
    const lifecycle = resolveRunLifecycle({
      status: input.status ?? 'running',
      startedAt: now,
      durationMs: input.durationMs,
    });

    const created = await this.repo.create({
      spaceId: input.spaceId,
      createdById: input.userId,
      experimentId: input.experimentId,
      sweepId: input.sweepId ?? null,
      protocolId: input.protocolId ?? null,
      name: input.name.trim(),
      status: lifecycle.status,
      device: input.device ?? null,
      gitBranch: input.gitBranch ?? null,
      gitCommit: input.gitCommit ?? null,
      durationMs: lifecycle.status === 'running' ? null : lifecycle.durationMs,
      finishedAt: lifecycle.status === 'running' ? null : lifecycle.finishedAt,
      startedAt: now,
      lastHeartbeatAt: now,
      hyperparameters: parseParamMap(
        input.hyperparameters,
      ) as Prisma.InputJsonObject,
      summaryMetrics: parseMetricMap(
        input.summaryMetrics,
      ) as Prisma.InputJsonObject,
      systemMetadata: (input.systemMetadata ?? {}) as Prisma.InputJsonObject,
      tags: normalizeRunTags(input.tags),
      gitDiffPatch: input.gitDiffPatch ?? null,
      envLockText: input.envLockText ?? null,
      cliCommand: input.cliCommand ?? null,
      notes: input.notes ?? null,
      isStarred: Boolean(input.isStarred),
      isBaseline: Boolean(input.isBaseline),
      isSota: Boolean(input.isSota),
      distributedGroup: input.distributedGroup?.trim() || null,
      worldSize: input.worldSize ?? null,
      nodeRank: input.nodeRank ?? null,
      benchmarkName: input.benchmarkName?.trim() || null,
    });
    const enriched = enrichRunHealth(created);
    this.events?.emit('experiment.run_created', {
      entityId: created.id,
      actorId: input.userId,
      spaceId: input.spaceId,
      verb: 'logged_run',
      field: 'run',
      newValue: created.name,
    });
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_CREATED, {
      spaceId: input.spaceId,
      runId: created.id,
      experimentId: created.experimentId,
      sweepId: created.sweepId,
      run: enriched,
    });
    return enriched;
  }

  async cloneRun(spaceId: string, userId: string, sourceRunId: string) {
    const source = await this.getById(spaceId, sourceRunId);
    return this.create({
      spaceId,
      userId,
      experimentId: source.experimentId,
      sweepId: source.sweepId ?? undefined,
      protocolId: source.protocolId ?? undefined,
      name: `${source.name} (clone)`,
      status: 'running',
      device: source.device ?? undefined,
      gitBranch: source.gitBranch ?? undefined,
      gitCommit: source.gitCommit ?? undefined,
      hyperparameters: parseParamMap(source.hyperparameters),
      tags: Array.isArray(source.tags) ? source.tags : [],
      cliCommand: source.cliCommand ?? undefined,
      notes: source.notes ?? undefined,
      benchmarkName: source.benchmarkName ?? undefined,
    });
  }

  async heartbeat(spaceId: string, id: string) {
    await this.getById(spaceId, id);
    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(id);
    }
    const timestamp = new Date().toISOString();
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_HEARTBEAT, {
      spaceId,
      runId: id,
      lastHeartbeatAt: timestamp,
    });
    return { alive: true, timestamp };
  }

  async freezeRun(spaceId: string, id: string, reason?: string) {
    const existing = await this.getById(spaceId, id);
    if (existing.isFrozen) {
      return existing;
    }
    await this.repo.update(spaceId, id, {
      isFrozen: true,
      frozenAt: new Date(),
      frozenReason:
        reason?.trim() ||
        'Locked for camera-ready reproducibility verification',
    });
    const updated = await this.getById(spaceId, id);
    this.events?.emit('experiment.run_frozen', {
      entityId: id,
      actorId: existing.createdById,
      spaceId,
      verb: 'froze_run',
      field: 'run',
      newValue: existing.name,
    });
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED, {
      spaceId,
      runId: id,
      experimentId: updated.experimentId,
      sweepId: updated.sweepId,
      run: updated,
    });
    return updated;
  }

  async update(spaceId: string, id: string, input: UpdateRunInput) {
    const existing = await this.getById(spaceId, id);
    const patch = buildRunUpdatePatch(
      existing as {
        status: typeof existing.status;
        startedAt: Date;
        durationMs: number | null;
        isFrozen?: boolean;
        name?: string;
      },
      input,
    );
    if (input.isBaseline) {
      await this.repo.clearBaselineInExperiment(spaceId, existing.experimentId);
    }
    await this.repo.update(spaceId, id, patch);

    const updated = await this.getById(spaceId, id);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED, {
      spaceId,
      runId: id,
      experimentId: updated.experimentId,
      sweepId: updated.sweepId,
      run: updated,
      clearedOtherBaselines: Boolean(input.isBaseline),
    });
    return updated;
  }

  async softDelete(spaceId: string, id: string) {
    const existing = await this.getById(spaceId, id);
    assertRunNotFrozen(
      existing as { isFrozen?: boolean; name?: string },
      'deleting a frozen publication run',
    );
    await this.repo.update(spaceId, id, { deletedAt: new Date() });
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_DELETED, {
      spaceId,
      runId: id,
      experimentId: existing.experimentId,
      sweepId: existing.sweepId,
      permanent: false,
    });
    return { deleted: true };
  }

  async restore(spaceId: string, id: string) {
    await this.getById(spaceId, id);
    await this.repo.update(spaceId, id, { deletedAt: null });
    const restored = await this.getById(spaceId, id);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED, {
      spaceId,
      runId: id,
      experimentId: restored.experimentId,
      sweepId: restored.sweepId,
      run: restored,
      action: 'restored',
    });
    return restored;
  }

  async hardDelete(spaceId: string, id: string) {
    const res = await this.repo.hardDeleteTrashed(spaceId, id);
    if (res.count === 0) {
      throw new NotFoundException(`Trashed run ${id} not found`);
    }
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_DELETED, {
      spaceId,
      runId: id,
      permanent: true,
    });
    return { deleted: true, permanent: true };
  }

  async appendMetrics(
    spaceId: string,
    runId: string,
    points: ReadonlyArray<{ key: string; step: number; value: number }>,
  ) {
    const existing = await this.getById(spaceId, runId);
    assertRunNotFrozen(
      existing as { isFrozen?: boolean; name?: string },
      'appending new metric points',
    );
    const valid = points.filter((p) => Number.isFinite(p.value));
    const res = this.metricChunksRepo
      ? await this.metricChunksRepo.appendChunkedMetrics(runId, valid)
      : await this.repo.appendMetrics(
          valid.map((p) => ({
            runId,
            key: p.key,
            step: p.step,
            value: p.value,
          })),
        );
    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(runId);
    }
    if (valid.length > 0) {
      const recordedAt = new Date().toISOString();
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_METRICS_APPENDED, {
        spaceId,
        runId,
        points: valid.map((p) => ({
          key: p.key,
          step: p.step,
          value: p.value,
          recordedAt,
        })),
      });
    }
    return { count: res.count };
  }

  async listMetrics(
    spaceId: string,
    runId: string,
    key?: string,
    maxPoints = 500,
  ) {
    await this.getById(spaceId, runId);
    const chunkRows = this.metricChunksRepo
      ? await this.metricChunksRepo.listChunkedMetricsM4(runId, key, maxPoints)
      : null;

    if (chunkRows && chunkRows.length > 0) {
      return downsampleByMetricKey(chunkRows, maxPoints);
    }

    const rows =
      typeof this.repo.listMetricsM4 === 'function'
        ? await this.repo.listMetricsM4(runId, key, maxPoints)
        : await this.repo.listMetrics(runId, key);
    return downsampleByMetricKey(rows, maxPoints);
  }

  async listPointsForRuns(
    runIds: readonly string[],
    keys?: readonly string[],
    maxPoints = 400,
  ) {
    if (this.metricChunksRepo) {
      const chunkRes = await this.metricChunksRepo.listChunkedMetricsForRunsM4(
        runIds,
        keys,
        maxPoints,
      );
      const missingIds = runIds.filter((id) => !chunkRes.coveredRunIds.has(id));
      const legacyPoints =
        missingIds.length > 0
          ? typeof this.repo.listMetricsForRunsM4 === 'function'
            ? await this.repo.listMetricsForRunsM4(missingIds, keys, maxPoints)
            : await this.repo.listMetricsForRuns(missingIds, keys)
          : [];
      return [...chunkRes.points, ...legacyPoints];
    }

    return typeof this.repo.listMetricsForRunsM4 === 'function'
      ? this.repo.listMetricsForRunsM4(runIds, keys, maxPoints)
      : this.repo.listMetricsForRuns(runIds, keys);
  }

  async getMetricsMatrix(
    spaceId: string,
    runIds: readonly string[],
    keys?: readonly string[],
    maxPoints = 400,
  ) {
    const validRuns = await this.repo.findByIds(spaceId, runIds);
    const validIds = validRuns.map((r) => r.id);
    const points = await this.listPointsForRuns(validIds, keys, maxPoints);
    return buildRunMetricsMatrix(validIds, points, maxPoints);
  }

  async appendLogs(
    spaceId: string,
    runId: string,
    entries: ReadonlyArray<{ level?: string; message: string }>,
  ) {
    const existing = await this.getById(spaceId, runId);
    assertRunNotFrozen(
      existing as { isFrozen?: boolean; name?: string },
      'appending new logs',
    );
    const startSeq = await this.repo.getNextLogSeq(runId);
    const normalizedEntries = entries.map((entry, idx) => ({
      runId,
      seq: startSeq + idx,
      level: entry.level ?? 'info',
      message: entry.message,
    }));
    const res = await this.repo.appendLogs(normalizedEntries);
    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(runId);
    }
    if (normalizedEntries.length > 0) {
      const createdAt = new Date().toISOString();
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_LOGS_APPENDED, {
        spaceId,
        runId,
        entries: normalizedEntries.map((e) => ({
          seq: e.seq,
          level: e.level,
          message: e.message,
          createdAt,
        })),
      });
    }
    return res;
  }

  async listLogs(
    spaceId: string,
    runId: string,
    queryOrLimit?: number | ListLogsQuery,
  ) {
    await this.getById(spaceId, runId);
    return this.repo.listLogs(runId, queryOrLimit);
  }
}

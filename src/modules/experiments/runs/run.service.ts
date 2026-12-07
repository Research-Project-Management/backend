import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma, RunStatus } from '@prisma/client';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import { downsampleByMetricKey } from './domain/lttb.domain';
import { buildRunMetricsMatrix } from './domain/metrics-matrix.domain';
import {
  canTransitionRunStatus,
  isRunStalled,
  normalizeRunTags,
  resolveRunLifecycle,
} from './domain/run.domain';
import { MetricChunksRepository } from './metric-chunks.service';
import { RunFacetsRepository } from './run-facets.repository';
import { RunQueryRepository } from './run-query.service';
import {
  type ListLogsQuery,
  type ListRunsQuery,
  RunRepository,
} from './run.repository';
import type { CreateRunInput, UpdateRunInput } from './run-inputs.type';

export type { CreateRunInput, UpdateRunInput };

function enrichRunHealth<
  T extends {
    status: RunStatus;
    startedAt: Date;
    lastHeartbeatAt?: Date | null;
  },
>(run: T): T & { isStalled: boolean } {
  return {
    ...run,
    isStalled: isRunStalled({
      status: run.status,
      startedAt: run.startedAt,
      lastHeartbeatAt: run.lastHeartbeatAt ?? null,
    }),
  };
}

function assertRunNotFrozen(
  run: { isFrozen?: boolean; name?: string },
  attemptedMutation: string,
) {
  if (run.isFrozen) {
    throw new BadRequestException(
      `Run "${run.name ?? 'target'}" is camera-ready frozen and prohibits ${attemptedMutation}`,
    );
  }
}

@Injectable()
export class RunService {
  private readonly lastEmitByKey = new Map<string, number>();

  constructor(
    private readonly repo: RunRepository,
    @Optional()
    private readonly realtime?: RealtimeFacade,
    @Optional()
    private readonly facetsRepo?: RunFacetsRepository,
    @Optional()
    private readonly runQueryRepo?: RunQueryRepository,
    @Optional()
    private readonly metricChunksRepo?: MetricChunksRepository,
    @Optional()
    private readonly events?: EventEmitter2,
  ) {}

  private emitRealtime(
    spaceId: string,
    kind: 'run' | 'metrics' | 'logs',
    runId: string,
  ) {
    const now = Date.now();
    if (kind !== 'run') {
      const key = `${runId}:${kind}`;
      const prev = this.lastEmitByKey.get(key) ?? 0;
      if (now - prev < 250) return;
      this.lastEmitByKey.set(key, now);
      if (this.lastEmitByKey.size > 2000) this.lastEmitByKey.clear();
    }
    this.realtime?.broadcastEvent(spaceId, 'experiment:updated', {
      spaceId,
      runId,
      kind,
      timestamp: now,
    });
  }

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
        manuscriptSyncCount: 0,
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
    this.emitRealtime(spaceId, 'run', 'trash');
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
    this.emitRealtime(input.spaceId, 'run', created.id);
    this.events?.emit('experiment.run_created', {
      entityId: created.id,
      actorId: input.userId,
      spaceId: input.spaceId,
      verb: 'logged_run',
      field: 'run',
      newValue: created.name,
    });
    return enrichRunHealth(created);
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
      benchmarkName:
        (source as { benchmarkName?: string | null }).benchmarkName ??
        undefined,
    });
  }

  async heartbeat(spaceId: string, id: string) {
    await this.getById(spaceId, id);
    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(id);
    }
    return { alive: true, timestamp: new Date().toISOString() };
  }

  async freezeRun(spaceId: string, id: string, reason?: string) {
    const existing = await this.getById(spaceId, id);
    if ((existing as { isFrozen?: boolean }).isFrozen) {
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
    this.emitRealtime(spaceId, 'run', id);
    this.events?.emit('experiment.run_frozen', {
      entityId: id,
      actorId: existing.createdById,
      spaceId,
      verb: 'froze_run',
      field: 'run',
      newValue: existing.name,
    });
    return updated;
  }

  async update(spaceId: string, id: string, input: UpdateRunInput) {
    const existing = await this.getById(spaceId, id);
    const mutatesScientificRecord =
      input.hyperparameters !== undefined ||
      input.summaryMetrics !== undefined ||
      input.status !== undefined ||
      input.gitCommit !== undefined ||
      input.gitDiffPatch !== undefined ||
      input.envLockText !== undefined;

    if (mutatesScientificRecord) {
      assertRunNotFrozen(
        existing as { isFrozen?: boolean; name?: string },
        'modifying recorded metrics, hyperparameters, or provenance',
      );
    }

    if (
      input.status &&
      !canTransitionRunStatus(existing.status, input.status)
    ) {
      throw new BadRequestException(
        `Cannot transition run from ${existing.status} to ${input.status}`,
      );
    }
    if (input.isBaseline) {
      await this.repo.clearBaselineInExperiment(spaceId, existing.experimentId);
    }

    const lifecycle = input.status
      ? resolveRunLifecycle({
          status: input.status,
          startedAt: existing.startedAt,
          durationMs: input.durationMs ?? existing.durationMs,
        })
      : null;

    await this.repo.update(spaceId, id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.sweepId !== undefined ? { sweepId: input.sweepId } : {}),
      ...(input.protocolId !== undefined
        ? { protocolId: input.protocolId }
        : {}),
      ...(lifecycle
        ? {
            status: lifecycle.status,
            finishedAt:
              lifecycle.status === 'running' ? null : lifecycle.finishedAt,
            durationMs:
              lifecycle.status === 'running' ? null : lifecycle.durationMs,
          }
        : {}),
      ...(input.device !== undefined ? { device: input.device } : {}),
      ...(input.gitBranch !== undefined ? { gitBranch: input.gitBranch } : {}),
      ...(input.gitCommit !== undefined ? { gitCommit: input.gitCommit } : {}),
      ...(input.hyperparameters !== undefined
        ? {
            hyperparameters: parseParamMap(
              input.hyperparameters,
            ) as Prisma.InputJsonObject,
          }
        : {}),
      ...(input.summaryMetrics !== undefined
        ? {
            summaryMetrics: parseMetricMap(
              input.summaryMetrics,
            ) as Prisma.InputJsonObject,
          }
        : {}),
      ...(input.systemMetadata !== undefined
        ? { systemMetadata: input.systemMetadata as Prisma.InputJsonObject }
        : {}),
      ...(input.tags !== undefined
        ? { tags: normalizeRunTags(input.tags) }
        : {}),
      ...(input.gitDiffPatch !== undefined
        ? { gitDiffPatch: input.gitDiffPatch }
        : {}),
      ...(input.envLockText !== undefined
        ? { envLockText: input.envLockText }
        : {}),
      ...(input.cliCommand !== undefined
        ? { cliCommand: input.cliCommand }
        : {}),
      ...(input.exitReason !== undefined
        ? { exitReason: input.exitReason }
        : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.isStarred !== undefined ? { isStarred: input.isStarred } : {}),
      ...(input.isBaseline !== undefined
        ? { isBaseline: input.isBaseline }
        : {}),
      ...(input.isSota !== undefined ? { isSota: input.isSota } : {}),
      ...(input.distributedGroup !== undefined
        ? { distributedGroup: input.distributedGroup }
        : {}),
      ...(input.worldSize !== undefined ? { worldSize: input.worldSize } : {}),
      ...(input.nodeRank !== undefined ? { nodeRank: input.nodeRank } : {}),
      ...(input.benchmarkName !== undefined
        ? { benchmarkName: input.benchmarkName }
        : {}),
      lastHeartbeatAt: new Date(),
    });

    const updated = await this.getById(spaceId, id);
    this.emitRealtime(spaceId, 'run', id);
    return updated;
  }

  async softDelete(spaceId: string, id: string) {
    const existing = await this.getById(spaceId, id);
    assertRunNotFrozen(
      existing as { isFrozen?: boolean; name?: string },
      'deleting a frozen publication run',
    );
    await this.repo.update(spaceId, id, { deletedAt: new Date() });
    return { deleted: true };
  }

  async restore(spaceId: string, id: string) {
    await this.getById(spaceId, id);
    await this.repo.update(spaceId, id, { deletedAt: null });
    const updated = await this.getById(spaceId, id);
    this.emitRealtime(spaceId, 'run', id);
    return updated;
  }

  async hardDelete(spaceId: string, id: string) {
    const res = await this.repo.hardDeleteTrashed(spaceId, id);
    if (res.count === 0) {
      throw new NotFoundException(`Trashed run ${id} not found`);
    }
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
    if (valid.length > 0) this.emitRealtime(spaceId, 'metrics', runId);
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
    const res = await this.repo.appendLogs(
      entries.map((entry, idx) => ({
        runId,
        seq: startSeq + idx,
        level: entry.level ?? 'info',
        message: entry.message,
      })),
    );
    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(runId);
    }
    if (entries.length > 0) this.emitRealtime(spaceId, 'logs', runId);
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

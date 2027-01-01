import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { GithubPageSyncService } from '@/modules/integrations/github-page-sync.service';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { EXPERIMENTS_REDIS_KEYS } from '../core/types/redis-keys.type';
import { ExperimentsCacheService } from '../core/experiments-cache.service';
import { downsampleByMetricKey } from './domain/lttb.domain';
import { buildRunMetricsMatrix } from './domain/metrics-matrix.domain';
import {
  buildStandardRunNextCursor,
  resolveStandardRunCursor,
} from './domain/run-cursor.domain';
import { MetricChunksRepository } from './metric-chunks.service';
import { RunFacetsRepository } from './run-facets.repository';
import type { CreateRunInput, UpdateRunInput } from './run-inputs.type';
import {
  assertRunNotFrozen,
  buildCloneRunInput,
  buildMergeFallbackInput,
  buildRunCreateData,
  buildRunUpdatePatch,
  enrichRunHealth,
  parseAtomicMergePatch,
} from './run-mutation.service';
import { RunQueryRepository } from './run-query.service';
import {
  type ListLogsQuery,
  type ListRunsQuery,
  RunRepository,
} from './run.repository';

export type { CreateRunInput, UpdateRunInput };

type GitReferenceInput = {
  userId: string;
  gitRepository?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
};

@Injectable()
export class RunService {
  constructor(
    private readonly repo: RunRepository,
    @Optional() private readonly facetsRepo?: RunFacetsRepository,
    @Optional() private readonly runQueryRepo?: RunQueryRepository,
    @Optional() private readonly metricChunksRepo?: MetricChunksRepository,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly expCache?: ExperimentsCacheService,
    @Optional() private readonly githubSync?: GithubPageSyncService,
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
        nextCursor: matched.nextCursor ?? null,
        hasNextPage: matched.hasNextPage ?? false,
      };
    }

    const resolvedCursor = resolveStandardRunCursor(query);
    if (!resolvedCursor) {
      throw new BadRequestException('Invalid pagination cursor');
    }
    const res = await this.repo.list({
      ...query,
      decodedCursor: resolvedCursor.decodedCursor,
    });
    return {
      items: res.items.map(enrichRunHealth),
      total: res.total,
      nextCursor: buildStandardRunNextCursor({
        hasNextPage: res.hasNextPage,
        lastItem: res.items[res.items.length - 1],
        sortField: resolvedCursor.sortField,
        sortDir: resolvedCursor.sortDir,
        skip: res.skip,
        pageCount: res.items.length,
      }),
      hasNextPage: res.hasNextPage,
    };
  }
  async getFacets(spaceId: string, experimentId?: string) {
    if (!this.facetsRepo) {
      return {
        counts: { all: 0, starred: 0, benchmarks: 0, trash: 0, stalled: 0 },
        devices: [],
        tags: [],
        metricKeys: [],
        paramKeys: [],
      };
    }
    const facetsRepo = this.facetsRepo;
    if (!this.expCache) return facetsRepo.getFacets(spaceId, experimentId);
    return this.expCache.getVersionedOrCompute(
      EXPERIMENTS_REDIS_KEYS.facetsEpoch(spaceId),
      (epoch) => EXPERIMENTS_REDIS_KEYS.facets(spaceId, experimentId, epoch),
      EXPERIMENTS_REDIS_KEYS.facetsTtlSeconds,
      () => facetsRepo.getFacets(spaceId, experimentId),
    );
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
      if (res.deletedGroups > 0) {
        this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
          spaceId,
          action: 'trash_emptied',
          permanent: true,
        });
      }
    }
    return res;
  }
  async getById(spaceId: string, id: string) {
    const run = await this.repo.findById(spaceId, id);
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    return enrichRunHealth(run);
  }
  private async assertRunRelationsInSpace(
    spaceId: string,
    experimentId: string,
    sweepId?: string | null,
    protocolId?: string | null,
  ) {
    if (sweepId && typeof this.repo.findSweepInSpace === 'function') {
      const sweep = await this.repo.findSweepInSpace(spaceId, sweepId);
      if (!sweep)
        throw new NotFoundException(`Sweep ${sweepId} not found in space`);
      if (sweep.experimentId !== experimentId) {
        throw new BadRequestException(
          'Sweep does not belong to the target experiment',
        );
      }
    }
    if (protocolId && typeof this.repo.findProtocolInSpace === 'function') {
      const proto = await this.repo.findProtocolInSpace(spaceId, protocolId);
      if (!proto)
        throw new NotFoundException(
          `Protocol ${protocolId} not found in space`,
        );
    }
  }
  async create(input: CreateRunInput) {
    if (typeof this.repo.findExperimentInSpace === 'function') {
      const exp = await this.repo.findExperimentInSpace(
        input.spaceId,
        input.experimentId,
      );
      if (!exp) {
        throw new NotFoundException(
          `Experiment ${input.experimentId} not found in space`,
        );
      }
    }
    await this.assertRunRelationsInSpace(
      input.spaceId,
      input.experimentId,
      input.sweepId,
      input.protocolId,
    );

    const resolvedInput = await this.resolveGitReference(input);
    const created = await this.repo.create(buildRunCreateData(resolvedInput));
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

  private async resolveGitReference<T extends GitReferenceInput>(
    input: T,
  ): Promise<T> {
    if (!this.githubSync || !input.gitRepository || !input.gitBranch)
      return input;
    try {
      const gitCommit = await this.githubSync.getGithubBranchCommit(
        input.userId,
        input.gitRepository,
        input.gitBranch,
      );
      return { ...input, gitCommit };
    } catch (error) {
      throw new BadRequestException(
        `Could not verify GitHub reference ${input.gitRepository}@${input.gitBranch}. ${error instanceof Error ? error.message : 'Try again.'}`,
      );
    }
  }
  async cloneRun(spaceId: string, userId: string, sourceRunId: string) {
    const source = await this.getById(spaceId, sourceRunId);
    return this.create(buildCloneRunInput(spaceId, userId, source));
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

  async freezeRun(
    spaceId: string,
    id: string,
    reason?: string,
    actorId?: string,
  ) {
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
      actorId: actorId ?? existing.createdById,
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

  async update(
    spaceId: string,
    id: string,
    input: UpdateRunInput,
    userId?: string,
  ) {
    const existing = await this.getById(spaceId, id);
    await this.assertRunRelationsInSpace(
      spaceId,
      existing.experimentId,
      input.sweepId,
      input.protocolId,
    );
    const resolvedInput =
      userId &&
      (input.gitRepository !== undefined || input.gitBranch !== undefined)
        ? await this.resolveGitReference({
            ...input,
            userId,
            gitRepository: input.gitRepository ?? existing.gitRepository,
            gitBranch: input.gitBranch ?? existing.gitBranch,
          })
        : input;
    const patch = buildRunUpdatePatch(
      existing as {
        status: typeof existing.status;
        startedAt: Date;
        durationMs: number | null;
        isFrozen?: boolean;
        name?: string;
      },
      resolvedInput,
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
      clearedOtherBaselines: Boolean(resolvedInput.isBaseline),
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
    const existing =
      typeof this.repo.findByIdIncludingDeleted === 'function'
        ? await this.repo.findByIdIncludingDeleted(spaceId, id)
        : await this.repo.findById(spaceId, id);
    if (!existing) throw new NotFoundException(`Run ${id} not found`);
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
      return chunkRes.points;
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

  async mergeJsonFields(
    spaceId: string,
    id: string,
    patch: {
      hyperparameters?: Record<string, unknown>;
      summaryMetrics?: Record<string, unknown>;
      systemMetadata?: Record<string, unknown>;
      tags?: readonly string[];
    },
  ) {
    const existing = await this.getById(spaceId, id);
    if (
      patch.hyperparameters !== undefined ||
      patch.summaryMetrics !== undefined ||
      patch.systemMetadata !== undefined ||
      patch.tags !== undefined
    ) {
      assertRunNotFrozen(
        existing,
        'modifying recorded metrics, hyperparameters, or metadata',
      );
    }
    if (typeof this.repo.mergeJsonFieldsAtomically === 'function') {
      const updated = await this.repo.mergeJsonFieldsAtomically(
        spaceId,
        id,
        parseAtomicMergePatch(patch),
      );
      if (!updated) throw new NotFoundException(`Run ${id} not found`);
      const enriched = enrichRunHealth(updated);
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED, {
        spaceId,
        runId: id,
        experimentId: enriched.experimentId,
        sweepId: enriched.sweepId,
        run: enriched,
      });
      return enriched;
    }
    return this.update(spaceId, id, buildMergeFallbackInput(existing, patch));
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
    const cleaned = entries.map((entry) => ({
      level: entry.level ?? 'info',
      message: entry.message,
    }));

    let res: { count: number };
    let insertedRows: Array<{ seq: number; level: string; message: string }>;

    if (typeof this.repo.appendLogsAtomically === 'function') {
      const atomicRes = await this.repo.appendLogsAtomically(runId, cleaned);
      res = { count: atomicRes.count };
      insertedRows = atomicRes.rows;
    } else {
      const startSeq = await this.repo.getNextLogSeq(runId);
      const normalizedEntries = cleaned.map((entry, idx) => ({
        runId,
        seq: startSeq + idx,
        level: entry.level,
        message: entry.message,
      }));
      res = await this.repo.appendLogs(normalizedEntries);
      insertedRows = normalizedEntries;
    }

    if (typeof this.repo.touchHeartbeat === 'function') {
      await this.repo.touchHeartbeat(runId);
    }
    if (insertedRows.length > 0) {
      const createdAt = new Date().toISOString();
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_LOGS_APPENDED, {
        spaceId,
        runId,
        entries: insertedRows.map((e) => ({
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

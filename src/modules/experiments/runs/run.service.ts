import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Prisma, RunStatus } from '@prisma/client';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import { downsampleByMetricKey } from './domain/lttb.domain';
import { buildRunMetricsMatrix } from './domain/metrics-matrix.domain';
import {
  canTransitionRunStatus,
  resolveRunLifecycle,
} from './domain/run.domain';
import { type ListRunsQuery, RunRepository } from './run.repository';

export interface CreateRunInput {
  spaceId: string;
  userId: string;
  experimentId: string;
  sweepId?: string;
  protocolId?: string;
  name: string;
  status?: RunStatus;
  device?: string;
  gitBranch?: string;
  gitCommit?: string;
  durationMs?: number;
  hyperparameters?: Record<string, unknown>;
  summaryMetrics?: Record<string, unknown>;
  notes?: string;
}

export interface UpdateRunInput {
  name?: string;
  sweepId?: string | null;
  protocolId?: string | null;
  status?: RunStatus;
  device?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  durationMs?: number | null;
  hyperparameters?: Record<string, unknown>;
  summaryMetrics?: Record<string, unknown>;
  notes?: string | null;
  isStarred?: boolean;
  isBaseline?: boolean;
  isSota?: boolean;
}

@Injectable()
export class RunService {
  constructor(
    private readonly repo: RunRepository,
    @Optional()
    private readonly realtime?: RealtimeFacade,
  ) {}

  private emitRealtime(
    spaceId: string,
    kind: 'run' | 'metrics' | 'logs',
    runId: string,
  ) {
    this.realtime?.broadcastEvent(spaceId, 'experiment:updated', {
      spaceId,
      runId,
      kind,
      timestamp: Date.now(),
    });
  }

  list(query: ListRunsQuery) {
    return this.repo.list(query);
  }

  async getById(spaceId: string, id: string) {
    const run = await this.repo.findById(spaceId, id);
    if (!run) throw new NotFoundException(`Run ${id} not found`);
    return run;
  }

  async create(input: CreateRunInput) {
    const startedAt = new Date();
    const lifecycle = resolveRunLifecycle({
      status: input.status ?? 'running',
      startedAt,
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
      startedAt,
      hyperparameters: parseParamMap(
        input.hyperparameters,
      ) as Prisma.InputJsonObject,
      summaryMetrics: parseMetricMap(
        input.summaryMetrics,
      ) as Prisma.InputJsonObject,
      notes: input.notes ?? null,
    });
    this.emitRealtime(input.spaceId, 'run', created.id);
    return created;
  }

  async update(spaceId: string, id: string, input: UpdateRunInput) {
    const existing = await this.getById(spaceId, id);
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
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.isStarred !== undefined ? { isStarred: input.isStarred } : {}),
      ...(input.isBaseline !== undefined
        ? { isBaseline: input.isBaseline }
        : {}),
      ...(input.isSota !== undefined ? { isSota: input.isSota } : {}),
    });

    const updated = await this.getById(spaceId, id);
    this.emitRealtime(spaceId, 'run', id);
    return updated;
  }

  async softDelete(spaceId: string, id: string) {
    await this.getById(spaceId, id);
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
    await this.getById(spaceId, runId);
    const valid = points.filter((p) => Number.isFinite(p.value));
    const res = await this.repo.appendMetrics(
      valid.map((p) => ({ runId, key: p.key, step: p.step, value: p.value })),
    );
    if (valid.length > 0) this.emitRealtime(spaceId, 'metrics', runId);
    return res;
  }

  async listMetrics(
    spaceId: string,
    runId: string,
    key?: string,
    maxPoints = 500,
  ) {
    await this.getById(spaceId, runId);
    const rows = await this.repo.listMetrics(runId, key);
    return downsampleByMetricKey(rows, maxPoints);
  }

  async getMetricsMatrix(
    spaceId: string,
    runIds: readonly string[],
    keys?: readonly string[],
    maxPoints = 400,
  ) {
    const validRuns = await this.repo.findByIds(spaceId, runIds);
    const validIds = validRuns.map((r) => r.id);
    const points = await this.repo.listMetricsForRuns(validIds, keys);
    return buildRunMetricsMatrix(validIds, points, maxPoints);
  }

  async appendLogs(
    spaceId: string,
    runId: string,
    entries: ReadonlyArray<{ level?: string; message: string }>,
  ) {
    await this.getById(spaceId, runId);
    const startSeq = await this.repo.getNextLogSeq(runId);
    const res = await this.repo.appendLogs(
      entries.map((entry, idx) => ({
        runId,
        seq: startSeq + idx,
        level: entry.level ?? 'info',
        message: entry.message,
      })),
    );
    if (entries.length > 0) this.emitRealtime(spaceId, 'logs', runId);
    return res;
  }

  async listLogs(spaceId: string, runId: string, limit?: number) {
    await this.getById(spaceId, runId);
    return this.repo.listLogs(runId, limit);
  }
}

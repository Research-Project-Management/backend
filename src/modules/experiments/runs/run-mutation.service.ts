import { BadRequestException } from '@nestjs/common';
import type { Prisma, RunStatus } from '@prisma/client';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import {
  canTransitionRunStatus,
  isRunStalled,
  normalizeRunTags,
  resolveRunLifecycle,
} from './domain/run.domain';
import type { CreateRunInput, UpdateRunInput } from './run-inputs.type';

export function enrichRunHealth<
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

export function assertRunNotFrozen(
  run: { isFrozen?: boolean; name?: string },
  attemptedMutation: string,
): void {
  if (run.isFrozen) {
    throw new BadRequestException(
      `Run "${run.name ?? 'target'}" is camera-ready frozen and prohibits ${attemptedMutation}`,
    );
  }
}

export function buildRunUpdatePatch(
  existing: {
    status: RunStatus;
    startedAt: Date;
    durationMs: number | null;
    isFrozen?: boolean;
    name?: string;
  },
  input: UpdateRunInput,
): Prisma.ExperimentRunUncheckedUpdateManyInput {
  const gitReferenceChanged =
    input.gitRepository !== undefined || input.gitBranch !== undefined;
  const mutatesScientificRecord =
    input.name !== undefined ||
    input.sweepId !== undefined ||
    input.protocolId !== undefined ||
    input.device !== undefined ||
    input.gitRepository !== undefined ||
    input.gitBranch !== undefined ||
    input.hyperparameters !== undefined ||
    input.summaryMetrics !== undefined ||
    input.systemMetadata !== undefined ||
    input.tags !== undefined ||
    input.status !== undefined ||
    input.gitCommit !== undefined ||
    input.gitDiffPatch !== undefined ||
    input.envLockText !== undefined ||
    input.cliCommand !== undefined ||
    input.exitReason !== undefined ||
    input.isBaseline !== undefined ||
    input.isSota !== undefined ||
    input.distributedGroup !== undefined ||
    input.worldSize !== undefined ||
    input.nodeRank !== undefined ||
    input.benchmarkName !== undefined;

  if (mutatesScientificRecord) {
    assertRunNotFrozen(
      existing,
      'modifying recorded metrics, hyperparameters, or provenance',
    );
  }

  if (input.status && !canTransitionRunStatus(existing.status, input.status)) {
    throw new BadRequestException(
      `Cannot transition run from ${existing.status} to ${input.status}`,
    );
  }

  const lifecycle = input.status
    ? resolveRunLifecycle({
        status: input.status,
        startedAt: existing.startedAt,
        durationMs: input.durationMs ?? existing.durationMs,
      })
    : null;

  return {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.sweepId !== undefined ? { sweepId: input.sweepId } : {}),
    ...(input.protocolId !== undefined ? { protocolId: input.protocolId } : {}),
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
    ...(input.gitRepository !== undefined
      ? { gitRepository: input.gitRepository }
      : {}),
    ...(input.gitBranch !== undefined ? { gitBranch: input.gitBranch } : {}),
    ...(input.gitCommit !== undefined
      ? { gitCommit: input.gitCommit }
      : gitReferenceChanged
        ? { gitCommit: null }
        : {}),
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
    ...(input.tags !== undefined ? { tags: normalizeRunTags(input.tags) } : {}),
    ...(input.gitDiffPatch !== undefined
      ? { gitDiffPatch: input.gitDiffPatch }
      : {}),
    ...(input.envLockText !== undefined
      ? { envLockText: input.envLockText }
      : {}),
    ...(input.cliCommand !== undefined ? { cliCommand: input.cliCommand } : {}),
    ...(input.exitReason !== undefined ? { exitReason: input.exitReason } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.isStarred !== undefined ? { isStarred: input.isStarred } : {}),
    ...(input.isBaseline !== undefined ? { isBaseline: input.isBaseline } : {}),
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
  };
}

export function buildMergeFallbackInput(
  existing: { hyperparameters: unknown; summaryMetrics: unknown },
  patch: {
    hyperparameters?: Record<string, unknown>;
    summaryMetrics?: Record<string, unknown>;
    systemMetadata?: Record<string, unknown>;
    tags?: readonly string[];
  },
): UpdateRunInput {
  return {
    ...(patch.hyperparameters !== undefined
      ? {
          hyperparameters: {
            ...parseParamMap(existing.hyperparameters),
            ...parseParamMap(patch.hyperparameters),
          },
        }
      : {}),
    ...(patch.summaryMetrics !== undefined
      ? {
          summaryMetrics: {
            ...parseMetricMap(existing.summaryMetrics),
            ...parseMetricMap(patch.summaryMetrics),
          },
        }
      : {}),
    ...(patch.systemMetadata !== undefined
      ? { systemMetadata: patch.systemMetadata }
      : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
  };
}

export function buildCloneRunInput(
  spaceId: string,
  userId: string,
  source: {
    experimentId: string;
    sweepId?: string | null;
    protocolId?: string | null;
    name: string;
    device?: string | null;
    gitRepository?: string | null;
    gitBranch?: string | null;
    gitCommit?: string | null;
    hyperparameters: unknown;
    tags?: unknown;
    cliCommand?: string | null;
    notes?: string | null;
    benchmarkName?: string | null;
  },
): CreateRunInput {
  return {
    spaceId,
    userId,
    experimentId: source.experimentId,
    sweepId: source.sweepId ?? undefined,
    protocolId: source.protocolId ?? undefined,
    name: `${source.name} (clone)`,
    status: 'running',
    device: source.device ?? undefined,
    gitRepository: source.gitRepository ?? undefined,
    gitBranch: source.gitBranch ?? undefined,
    gitCommit: source.gitCommit ?? undefined,
    captureSource: 'clone',
    hyperparameters: parseParamMap(source.hyperparameters),
    tags: Array.isArray(source.tags) ? source.tags : [],
    cliCommand: source.cliCommand ?? undefined,
    notes: source.notes ?? undefined,
    benchmarkName: source.benchmarkName ?? undefined,
  };
}

export function parseAtomicMergePatch(patch: {
  hyperparameters?: Record<string, unknown>;
  summaryMetrics?: Record<string, unknown>;
  systemMetadata?: Record<string, unknown>;
  tags?: readonly string[];
}) {
  return {
    ...(patch.hyperparameters !== undefined
      ? { hyperparameters: parseParamMap(patch.hyperparameters) }
      : {}),
    ...(patch.summaryMetrics !== undefined
      ? { summaryMetrics: parseMetricMap(patch.summaryMetrics) }
      : {}),
    ...(patch.systemMetadata !== undefined
      ? { systemMetadata: patch.systemMetadata }
      : {}),
    ...(patch.tags !== undefined ? { tags: normalizeRunTags(patch.tags) } : {}),
  };
}

export function buildRunCreateData(
  input: CreateRunInput,
): Prisma.ExperimentRunUncheckedCreateInput {
  const now = new Date();
  const lifecycle = resolveRunLifecycle({
    status: input.status ?? 'running',
    startedAt: now,
    durationMs: input.durationMs,
  });
  return {
    spaceId: input.spaceId,
    createdById: input.userId,
    experimentId: input.experimentId,
    sweepId: input.sweepId ?? null,
    protocolId: input.protocolId ?? null,
    name: input.name.trim(),
    captureSource: input.captureSource ?? 'manual',
    status: lifecycle.status,
    device: input.device ?? null,
    gitRepository: input.gitRepository ?? null,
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
  };
}

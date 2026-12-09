import { BadRequestException } from '@nestjs/common';
import type { Prisma, RunStatus } from '@prisma/client';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import {
  canTransitionRunStatus,
  isRunStalled,
  normalizeRunTags,
  resolveRunLifecycle,
} from './domain/run.domain';
import type { UpdateRunInput } from './run-inputs.type';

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
  const mutatesScientificRecord =
    input.hyperparameters !== undefined ||
    input.summaryMetrics !== undefined ||
    input.status !== undefined ||
    input.gitCommit !== undefined ||
    input.gitDiffPatch !== undefined ||
    input.envLockText !== undefined;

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

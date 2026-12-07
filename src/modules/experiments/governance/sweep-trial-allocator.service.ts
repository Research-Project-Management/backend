import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  asExperimentId,
  asRunId,
  parseMetricMap,
  parseParamMap,
} from '../core/types/experiments.type';
import { normalizeRunTags } from '../runs/domain/run.domain';
import {
  parsePrunerConfig,
  parseSearchSpace,
  suggestNextSweepTrial,
} from './domain/hpo.domain';
import {
  parseSecondaryObjectives,
  scalarizeMultiObjectiveRuns,
} from './domain/hpo-multiobjective.domain';
import { slugifyCapsuleName } from './domain/governance.domain';
import type { GovernanceRepository } from './governance.repository';
import type { RunRepository } from '../runs/run.repository';
import type { RunService } from '../runs/run.service';

export interface AllocateSweepTrialInput {
  spaceId: string;
  userId: string;
  sweepId: string;
  runName?: string;
  device?: string;
  gitBranch?: string;
  gitCommit?: string;
  tags?: readonly string[];
}

type LoadedSweep = NonNullable<
  Awaited<ReturnType<GovernanceRepository['findSweepById']>>
>;

function computeSuggestionForSweep(
  sweep: LoadedSweep,
  input: AllocateSweepTrialInput,
) {
  if (sweep.status !== 'active') {
    throw new BadRequestException(`Sweep ${sweep.name} is ${sweep.status}`);
  }
  if (
    typeof sweep.maxTrials === 'number' &&
    sweep.runs.length >= sweep.maxTrials
  ) {
    throw new BadRequestException(
      `Sweep reached maxTrials limit (${sweep.maxTrials})`,
    );
  }

  const searchSpace = parseSearchSpace(sweep.searchSpace);
  if (Object.keys(searchSpace).length === 0) {
    throw new BadRequestException(
      'Sweep does not define a hyperparameter searchSpace',
    );
  }

  const toSummary = (row: LoadedSweep['runs'][number]) => ({
    id: asRunId(row.id),
    experimentId: asExperimentId(row.experimentId),
    name: row.name,
    status: row.status,
    isBaseline: row.isBaseline,
    isSota: row.isSota,
    hyperparameters: parseParamMap(row.hyperparameters),
    summaryMetrics: parseMetricMap(row.summaryMetrics),
  });

  const completedSummaries = sweep.runs
    .filter((row) => row.status === 'completed')
    .map(toSummary);

  const pendingSummaries = sweep.runs
    .filter((row) => row.status === 'running')
    .map(toSummary);

  const trialNumber = sweep.runs.length + 1;
  const secondary = parseSecondaryObjectives(
    (sweep as { secondaryObjectives?: unknown }).secondaryObjectives,
  );
  const motpe = scalarizeMultiObjectiveRuns({
    completedRuns: completedSummaries,
    primaryKey: sweep.objectiveKey,
    primaryDirection: sweep.objectiveDirection,
    secondaryObjectives: secondary,
    trialIndex: sweep.runs.length,
  });

  const suggested = suggestNextSweepTrial({
    searchSpace,
    completedRuns: motpe.runs,
    pendingRuns: pendingSummaries,
    totalTrialCount: sweep.runs.length,
    method: sweep.method,
    objectiveKey: motpe.objectiveKey,
    direction: motpe.direction,
  });

  const runName =
    input.runName?.trim() ||
    `${slugifyCapsuleName(sweep.name)}-trial-${String(trialNumber).padStart(3, '0')}`;

  return {
    trialNumber,
    suggested,
    runName,
    prunerConfig: parsePrunerConfig(sweep.prunerConfig),
  };
}

export async function executeAskSweepTrial(
  deps: {
    repo: GovernanceRepository;
    runRepo: RunRepository;
    runService?: RunService;
  },
  input: AllocateSweepTrialInput,
) {
  if (typeof deps.repo.allocateSweepTrialAtomically === 'function') {
    const allocated = await deps.repo.allocateSweepTrialAtomically(
      input.spaceId,
      input.sweepId,
      async (sweep, tx) => {
        if (
          typeof sweep.maxTrials === 'number' &&
          sweep.runs.length >= sweep.maxTrials
        ) {
          await tx.experimentSweep.updateMany({
            where: { id: sweep.id, spaceId: input.spaceId },
            data: { status: 'completed' },
          });
        }
        const plan = computeSuggestionForSweep(sweep, input);
        const now = new Date();
        const createdRun = await tx.experimentRun.create({
          data: {
            spaceId: input.spaceId,
            createdById: input.userId,
            experimentId: sweep.experimentId,
            sweepId: sweep.id,
            name: plan.runName,
            status: 'running',
            device: input.device ?? null,
            gitBranch: input.gitBranch ?? null,
            gitCommit: input.gitCommit ?? null,
            startedAt: now,
            lastHeartbeatAt: now,
            hyperparameters: { ...plan.suggested } as Prisma.InputJsonObject,
            tags: normalizeRunTags(input.tags),
          },
        });
        return {
          trialNumber: plan.trialNumber,
          sweepId: sweep.id,
          runId: createdRun.id,
          runName: createdRun.name,
          objectiveKey: sweep.objectiveKey,
          objectiveDirection: sweep.objectiveDirection,
          hyperparameters: plan.suggested,
          prunerConfig: plan.prunerConfig,
        };
      },
    );
    if (!allocated) {
      throw new NotFoundException(`Sweep ${input.sweepId} not found`);
    }
    return allocated;
  }

  // Fallback for lightweight unit-test mocks without Prisma $transaction
  const sweep = await deps.repo.findSweepById(input.spaceId, input.sweepId);
  if (!sweep) throw new NotFoundException(`Sweep ${input.sweepId} not found`);
  if (
    typeof sweep.maxTrials === 'number' &&
    sweep.runs.length >= sweep.maxTrials
  ) {
    await deps.repo.updateSweep(input.spaceId, sweep.id, {
      status: 'completed',
    });
  }
  const plan = computeSuggestionForSweep(sweep, input);
  const createdRun = deps.runService
    ? await deps.runService.create({
        spaceId: input.spaceId,
        userId: input.userId,
        experimentId: sweep.experimentId,
        sweepId: sweep.id,
        name: plan.runName,
        status: 'running',
        device: input.device,
        gitBranch: input.gitBranch,
        gitCommit: input.gitCommit,
        hyperparameters: plan.suggested,
        tags: input.tags,
      })
    : await deps.runRepo.create({
        spaceId: input.spaceId,
        createdById: input.userId,
        experimentId: sweep.experimentId,
        sweepId: sweep.id,
        name: plan.runName,
        status: 'running',
        hyperparameters: { ...plan.suggested },
      });

  return {
    trialNumber: plan.trialNumber,
    sweepId: sweep.id,
    runId: createdRun.id,
    runName: createdRun.name,
    objectiveKey: sweep.objectiveKey,
    objectiveDirection: sweep.objectiveDirection,
    hyperparameters: plan.suggested,
    prunerConfig: plan.prunerConfig,
  };
}

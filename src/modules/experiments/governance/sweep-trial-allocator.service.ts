import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  asExperimentId,
  asRunId,
  type MetricDirection,
  parseMetricMap,
  parseParamMap,
} from '../core/types/experiments.type';
import {
  computeParetoFrontier,
  findBestSweepRun,
} from '../runs/domain/analytics.domain';
import { normalizeRunTags } from '../runs/domain/run.domain';
import {
  evaluateAshaPruner,
  parsePrunerConfig,
  parseSearchSpace,
  suggestNextSweepTrial,
} from './domain/hpo.domain';
import {
  parseSecondaryObjectives,
  scalarizeMultiObjectiveRuns,
} from './domain/hpo-multiobjective.domain';
import {
  computeParameterImportance,
  slugifyCapsuleName,
} from './domain/governance.domain';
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
  const secondary = parseSecondaryObjectives(sweep.secondaryObjectives);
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
          return {
            limitReached: true as const,
            maxTrials: sweep.maxTrials,
            sweepId: sweep.id,
          };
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
          limitReached: false as const,
          trialNumber: plan.trialNumber,
          sweepId: sweep.id,
          experimentId: sweep.experimentId,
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
    if (allocated.limitReached) {
      await deps.repo.updateSweep(input.spaceId, allocated.sweepId, {
        status: 'completed',
      });
      throw new BadRequestException(
        `Sweep reached maxTrials limit (${allocated.maxTrials})`,
      );
    }
    return {
      trialNumber: allocated.trialNumber,
      sweepId: allocated.sweepId,
      experimentId: allocated.experimentId,
      runId: allocated.runId,
      runName: allocated.runName,
      objectiveKey: allocated.objectiveKey,
      objectiveDirection: allocated.objectiveDirection,
      hyperparameters: allocated.hyperparameters,
      prunerConfig: allocated.prunerConfig,
    };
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
    experimentId: sweep.experimentId,
    runId: createdRun.id,
    runName: createdRun.name,
    objectiveKey: sweep.objectiveKey,
    objectiveDirection: sweep.objectiveDirection,
    hyperparameters: plan.suggested,
    prunerConfig: plan.prunerConfig,
  };
}

export async function executeEvaluateAshaForRun(
  deps: {
    repo: GovernanceRepository;
    runRepo: RunRepository;
    runService?: RunService;
  },
  params: {
    spaceId: string;
    sweepId: string;
    runId: string;
    metrics: ReadonlyArray<{ key: string; step: number; value: number }>;
  },
) {
  const sweep = await deps.repo.findSweepById(params.spaceId, params.sweepId);
  if (!sweep) return null;
  const prunerConfig = parsePrunerConfig(sweep.prunerConfig);
  if (!prunerConfig.enabled) return null;

  const matching = params.metrics.filter(
    (m) => m.key === sweep.objectiveKey && Number.isFinite(m.value),
  );
  if (matching.length === 0) return null;
  const latest = matching.reduce((a, b) => (b.step >= a.step ? b : a));

  const peerIds = sweep.runs
    .map((r) => r.id)
    .filter((rid) => rid !== params.runId);
  if (peerIds.length === 0) return null;

  const peerRows = deps.runService
    ? await deps.runService.listPointsForRuns(
        peerIds,
        [sweep.objectiveKey],
        1000,
      )
    : await deps.runRepo.listMetricsForRuns(peerIds, [sweep.objectiveKey]);

  const byPeer = new Map<string, { step: number; value: number }>();
  for (const row of peerRows) {
    if (row.step <= latest.step) {
      const prev = byPeer.get(row.runId);
      if (!prev || row.step >= prev.step) {
        byPeer.set(row.runId, { step: row.step, value: row.value });
      }
    }
  }

  return evaluateAshaPruner({
    config: prunerConfig,
    direction: sweep.objectiveDirection,
    currentStep: latest.step,
    currentValue: latest.value,
    peerPointsAtStep: Array.from(byPeer.values()),
  });
}

export async function executeAnalyzeSweep(
  repo: GovernanceRepository,
  spaceId: string,
  sweepId: string,
) {
  const sweep = await repo.findSweepById(spaceId, sweepId);
  if (!sweep) throw new NotFoundException(`Sweep ${sweepId} not found`);

  const summaries = sweep.runs.map((row) => ({
    id: asRunId(row.id),
    experimentId: asExperimentId(row.experimentId),
    name: row.name,
    status: row.status,
    isBaseline: row.isBaseline,
    isSota: row.isSota,
    hyperparameters: parseParamMap(row.hyperparameters),
    summaryMetrics: parseMetricMap(row.summaryMetrics),
  }));

  const completedSummaries = summaries.filter((s) => s.status === 'completed');
  const best = findBestSweepRun(
    completedSummaries.length > 0 ? completedSummaries : summaries,
    sweep.objectiveKey,
    sweep.objectiveDirection,
  );

  const bestSummary = best
    ? (summaries.find((item) => item.id === best.bestRunId) ?? null)
    : null;
  const parameterImportance = computeParameterImportance(
    summaries,
    sweep.objectiveKey,
  );

  const prunedCount = sweep.runs.filter(
    (r) => r.exitReason === 'pruned_asha',
  ).length;

  const secondaryObjectives = parseSecondaryObjectives(
    sweep.secondaryObjectives,
  );
  const dirMap: Record<string, MetricDirection> = {
    [sweep.objectiveKey]: sweep.objectiveDirection,
  };
  for (const sec of secondaryObjectives) dirMap[sec.key] = sec.direction;
  const paretoOptimalRunIds = computeParetoFrontier(
    summaries,
    [sweep.objectiveKey, ...secondaryObjectives.map((s) => s.key)],
    dirMap,
  );

  return {
    sweepId: sweep.id,
    sweep,
    searchSpace: parseSearchSpace(sweep.searchSpace),
    prunerConfig: parsePrunerConfig(sweep.prunerConfig),
    secondaryObjectives,
    paretoOptimalRunIds,
    bestRunId: best?.bestRunId ?? null,
    bestValue: best?.bestValue ?? null,
    bestRun:
      best && bestSummary
        ? {
            id: bestSummary.id,
            name: bestSummary.name,
            objectiveValue: best.bestValue,
          }
        : null,
    parameterImportance,
    trialCount: summaries.length,
    prunedCount,
  };
}

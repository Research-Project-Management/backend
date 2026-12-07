import * as crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ScalarValue } from '../../../src/modules/experiments/core/types/experiments.type';
import { resolveMetricDirection } from '../../../src/modules/experiments/runs/domain/metric-direction.domain';
import { createRng, hashSeed } from './curves-and-logs';
import type { CurveSpec, RunBlueprint, SweepBlueprint } from './seed.types';

function round6(val: number): number {
  return Number(val.toFixed(6));
}

export function generateUuidV7(timestampMs = Date.now()): string {
  const bytes = crypto.randomBytes(16);
  const ts = BigInt(Math.max(0, Math.floor(timestampMs)));
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function buildSweepHpoMetadata(sw: SweepBlueprint): {
  status: string;
  maxTrials: number;
  searchSpace: Prisma.InputJsonObject;
  prunerConfig: Prisma.InputJsonObject;
} {
  const gen = sw.trialGenerator;
  const searchSpace: Record<string, Prisma.InputJsonValue> = {};
  if (gen) {
    for (const [key, values] of Object.entries(gen.paramGrid)) {
      const nums = values.filter((v): v is number => typeof v === 'number');
      if (nums.length === values.length && nums.length >= 2) {
        const min = Math.min(...nums);
        const max = Math.max(...nums);
        const allInt = nums.every((n) => Number.isInteger(n));
        searchSpace[key] = allInt
          ? { type: 'int', min, max, step: 1 }
          : { type: 'float', min, max, log: min > 0 && max / min >= 5 };
      } else {
        searchSpace[key] = { type: 'categorical', choices: [...values] };
      }
    }
  }
  return {
    status: 'active',
    maxTrials: (gen?.count ?? 10) + 6,
    searchSpace,
    prunerConfig: {
      enabled: sw.method === 'bayesian' || sw.method === 'random',
      minResource: 40,
      reductionFactor: 3,
      maxResource: gen?.curveSteps ? gen.curveSteps * 10 : 3000,
    },
  };
}

export function buildRunProvenanceMetadata(
  rb: RunBlueprint,
  now: Date,
  finishedAt: Date | null,
): {
  tags: string[];
  systemMetadata: Prisma.InputJsonObject;
  cliCommand: string;
  exitReason: string | null;
  lastHeartbeatAt: Date | null;
  envLockText: string | null;
  gitDiffPatch: string | null;
} {
  const tags: string[] = [rb.groupCode.toLowerCase()];
  if (rb.isBaseline) tags.push('baseline', 'reference');
  if (rb.isSota) tags.push('sota', 'camera-ready');
  if (rb.sweepRefKey) tags.push('hpo-trial');
  if (rb.status === 'running') tags.push('live-stream');
  if (rb.status === 'failed') tags.push(rb.logProfile);

  const cliCommand = `torchrun --nproc_per_node=8 run_experiment.py --group ${rb.groupCode} --name ${rb.name} --commit ${rb.gitCommit}`;
  const exitReason =
    rb.status === 'completed'
      ? 'completed'
      : rb.status === 'failed'
        ? rb.logProfile
        : rb.status === 'cancelled'
          ? 'sigint_preempted'
          : null;

  const hasFullLock = Boolean(
    rb.capsule?.baseImage || rb.isSota || rb.isBaseline,
  );
  const envLockText = hasFullLock
    ? [
        'torch==2.5.1+cu124',
        'triton==3.1.0',
        'flash-attn==2.7.2.post1',
        'safetensors==0.4.5',
        'numpy==2.1.3',
      ].join('\n')
    : null;

  const gitDiffPatch =
    rb.isSota || rb.capsule
      ? [
          `diff --git a/configs/${rb.groupCode.toLowerCase()}.yaml b/configs/${rb.groupCode.toLowerCase()}.yaml`,
          '--- a/configs/default.yaml',
          `+++ b/configs/${rb.groupCode.toLowerCase()}.yaml`,
          '@@ -1,2 +1,2 @@',
          `-run_tag: baseline`,
          `+run_tag: ${rb.name}`,
        ].join('\n')
      : null;

  return {
    tags,
    systemMetadata: {
      accelerator: rb.device,
      cudaVersion: rb.capsule?.cudaVersion ?? '12.4',
      pythonVersion: rb.capsule?.pythonVersion ?? '3.11.9',
      ncclVersion: '2.21.5',
      kernel: 'Linux 6.11.0-x86_64',
    },
    cliCommand,
    exitReason,
    lastHeartbeatAt:
      rb.status === 'running' ? new Date(now.getTime() - 10_000) : finishedAt,
    envLockText,
    gitDiffPatch,
  };
}

export function expandSweepTrialBlueprints(
  sweep: SweepBlueprint,
): RunBlueprint[] {
  const gen = sweep.trialGenerator;
  if (!gen) return [];
  const rng = createRng(hashSeed(`sweep:${sweep.refKey}`));
  const paramKeys = Object.keys(gen.paramGrid);
  const trials: RunBlueprint[] = [];

  for (let i = 0; i < gen.count; i++) {
    const params: Record<string, ScalarValue> = {
      ...gen.baseParams,
      trial_id: i + 1,
      seed: 42,
    };

    let objectiveDelta = 0;
    for (let kIdx = 0; kIdx < paramKeys.length; kIdx++) {
      const key = paramKeys[kIdx];
      const choices = gen.paramGrid[key];
      const pickIdx =
        (i * (kIdx + 2) + Math.floor(rng() * choices.length)) % choices.length;
      const chosen = choices[pickIdx];
      params[key] = chosen;

      if (typeof chosen === 'number') {
        const numericChoices = choices.filter(
          (c): c is number => typeof c === 'number',
        );
        const mean =
          numericChoices.reduce((acc, v) => acc + v, 0) /
          Math.max(1, numericChoices.length);
        const weight = gen.paramWeights[key] ?? 0;
        objectiveDelta += (chosen - mean) * weight;
      }
    }

    const jitter = (rng() - 0.5) * Math.abs(gen.baseObjective) * 0.012;
    const objectiveVal = round6(gen.baseObjective + objectiveDelta + jitter);
    const metrics: Record<string, number> = {
      [sweep.objectiveKey]: objectiveVal,
    };

    for (const [secKey, spec] of Object.entries(gen.secondaryMetrics)) {
      const secNoise = (rng() - 0.5) * Math.abs(spec.base) * 0.015;
      metrics[secKey] = round6(
        spec.base +
          (objectiveVal - gen.baseObjective) * spec.slopeOnObjective +
          secNoise,
      );
    }

    const objDir = resolveMetricDirection(sweep.objectiveKey);
    const curves: CurveSpec[] = [
      {
        key: sweep.objectiveKey,
        kind: objDir === 'minimize' ? 'exp_decay' : 'exp_rise',
        start:
          objDir === 'minimize' ? objectiveVal * 2.25 : objectiveVal * 0.58,
        target: objectiveVal,
        noise: Math.max(0.002, Math.abs(objectiveVal) * 0.014),
        steps: gen.curveSteps,
      },
    ];

    const commitHex = hashSeed(`${sweep.refKey}:commit:${i}`)
      .toString(16)
      .padStart(8, '0');

    trials.push({
      refKey: `${sweep.refKey}-t${i + 1}`,
      groupCode: sweep.groupCode,
      sweepRefKey: sweep.refKey,
      name: `${gen.namePrefix}-${String(i + 1).padStart(2, '0')}`,
      status: 'completed',
      device: gen.device,
      gitBranch: gen.gitBranch,
      gitCommit: `bf91${commitHex}`,
      durationMs: Math.round(gen.baseDurationMs * (0.88 + rng() * 0.24)),
      hyperparameters: params,
      summaryMetrics: metrics,
      startedHoursAgo: Math.max(4, gen.startedHoursAgoBase - i * 3.5),
      authorSlot: i % 2 === 0 ? 'fellow' : 'owner',
      curves,
      logProfile: gen.logProfile,
      artifactLinks: gen.inputArtifactRefKey
        ? [{ artifactRefKey: gen.inputArtifactRefKey, role: 'input' }]
        : undefined,
    });
  }

  return trials;
}

export function expandRunReplicas(blueprint: RunBlueprint): RunBlueprint[] {
  const replicas = blueprint.seedReplicas;
  if (!replicas || replicas.length === 0) return [blueprint];

  return replicas.map((rep, idx) => {
    const jitteredMetrics: Record<string, number> = {};
    for (const [mKey, mVal] of Object.entries(blueprint.summaryMetrics)) {
      const sign = resolveMetricDirection(mKey) === 'minimize' ? -1 : 1;
      jitteredMetrics[mKey] = round6(mVal * (1 + sign * rep.jitterPct));
    }

    const jitteredCurves: CurveSpec[] = blueprint.curves.map((c) => {
      const sign = resolveMetricDirection(c.key) === 'minimize' ? -1 : 1;
      return {
        ...c,
        target: round6(c.target * (1 + sign * rep.jitterPct)),
      };
    });

    return {
      ...blueprint,
      refKey: `${blueprint.refKey}-s${rep.seed}`,
      name: `${blueprint.name}-s${rep.seed}`,
      gitCommit: `${blueprint.gitCommit.slice(0, 10)}${rep.commitSuffix}`,
      hyperparameters: {
        ...blueprint.hyperparameters,
        seed: rep.seed,
      },
      summaryMetrics: jitteredMetrics,
      curves: jitteredCurves,
      isBaseline: idx === 0 ? blueprint.isBaseline : false,
      isSota: idx === 0 ? blueprint.isSota : false,
      isStarred: rep.isStarred ?? (idx === 0 ? blueprint.isStarred : false),
      capsule: idx === 0 ? blueprint.capsule : undefined,
      startedHoursAgo: Math.max(1, blueprint.startedHoursAgo - idx * 0.6),
      seedReplicas: undefined,
    };
  });
}

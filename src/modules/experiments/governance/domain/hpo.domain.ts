// ============================================================================
// Pure Domain: Active Hyperparameter Optimization (TPE + Halton + Grid + ASHA)
// References:
//   - Bergstra et al. (NeurIPS 2011), "Algorithms for Hyper-Parameter Optimization" (TPE)
//   - Li et al. (MLSys 2020), "A System for Massively Parallel Hyperparameter Tuning" (ASHA)
// ============================================================================

import { sampleStandardDeviation } from 'simple-statistics';
import {
  createSeededPrng,
  sampleStandardNormal,
} from '../../core/domain/prng.domain';
import type {
  MetricDirection,
  ParamMap,
  RunSummary,
  ScalarValue,
  SweepMethod,
} from '../../core/types/experiments.type';

export type SearchParameterSpec =
  | {
      readonly type: 'float';
      readonly min: number;
      readonly max: number;
      readonly log?: boolean;
    }
  | {
      readonly type: 'int';
      readonly min: number;
      readonly max: number;
      readonly step?: number;
    }
  | {
      readonly type: 'categorical';
      readonly choices: readonly ScalarValue[];
    };

export type SweepSearchSpace = Readonly<Record<string, SearchParameterSpec>>;

export interface AshaPrunerConfig {
  readonly enabled: boolean;
  readonly minResource: number;
  readonly reductionFactor: number;
  readonly maxResource?: number;
}

export interface AshaPruneDecision {
  readonly shouldPrune: boolean;
  readonly rung: number | null;
  readonly threshold: number | null;
  readonly peerCount: number;
}

const HALTON_PRIMES = [
  2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53,
] as const;

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function parseSearchSpace(raw: unknown): SweepSearchSpace {
  if (!isRecord(raw)) return {};
  const result: Record<string, SearchParameterSpec> = {};

  for (const [key, specRaw] of Object.entries(raw)) {
    if (!isRecord(specRaw) || typeof specRaw.type !== 'string') continue;
    if (
      specRaw.type === 'float' ||
      specRaw.type === 'uniform' ||
      specRaw.type === 'log_uniform'
    ) {
      const min = Number(specRaw.min);
      const max = Number(specRaw.max);
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) continue;
      const log =
        (Boolean(specRaw.log) || specRaw.type === 'log_uniform') &&
        min > 0 &&
        max > 0;
      result[key] = { type: 'float', min, max, log };
    } else if (specRaw.type === 'int') {
      const min = Math.round(Number(specRaw.min));
      const max = Math.round(Number(specRaw.max));
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) continue;
      const stepRaw = Number(specRaw.step ?? 1);
      const step =
        Number.isFinite(stepRaw) && stepRaw >= 1 ? Math.round(stepRaw) : 1;
      result[key] = { type: 'int', min, max, step };
    } else if (
      specRaw.type === 'categorical' &&
      Array.isArray(specRaw.choices)
    ) {
      const choices = specRaw.choices.filter(
        (c): c is ScalarValue =>
          typeof c === 'string' ||
          typeof c === 'number' ||
          typeof c === 'boolean' ||
          c === null,
      );
      if (choices.length > 0) {
        result[key] = { type: 'categorical', choices };
      }
    }
  }
  return result;
}

export function parsePrunerConfig(raw: unknown): AshaPrunerConfig {
  if (!isRecord(raw)) {
    return { enabled: false, minResource: 5, reductionFactor: 3 };
  }
  const enabled = Boolean(raw.enabled);
  const minResRaw = Number(raw.minResource ?? 5);
  const redRaw = Number(raw.reductionFactor ?? 3);
  const maxResRaw =
    raw.maxResource !== undefined ? Number(raw.maxResource) : undefined;

  return {
    enabled,
    minResource:
      Number.isFinite(minResRaw) && minResRaw >= 1 ? Math.floor(minResRaw) : 5,
    reductionFactor:
      Number.isFinite(redRaw) && redRaw >= 2 ? Math.floor(redRaw) : 3,
    ...(maxResRaw !== undefined && Number.isFinite(maxResRaw) && maxResRaw > 0
      ? { maxResource: Math.floor(maxResRaw) }
      : {}),
  };
}

const mulberry32 = createSeededPrng;

function haltonRadicalInverse(index: number, base: number): number {
  let result = 0;
  let f = 1 / base;
  let i = index;
  while (i > 0) {
    result += f * (i % base);
    i = Math.floor(i / base);
    f /= base;
  }
  return result;
}

function unitToParameterValue(
  uRaw: number,
  spec: SearchParameterSpec,
): ScalarValue {
  const u = Math.min(1, Math.max(0, uRaw));
  if (spec.type === 'float') {
    if (spec.min === spec.max) return spec.min;
    if (spec.log && spec.min > 0 && spec.max > 0) {
      const logVal =
        Math.log(spec.min) + u * (Math.log(spec.max) - Math.log(spec.min));
      return Number(Math.exp(logVal).toPrecision(6));
    }
    return Number((spec.min + u * (spec.max - spec.min)).toPrecision(6));
  }
  if (spec.type === 'int') {
    const step = spec.step ?? 1;
    const totalSteps = Math.floor((spec.max - spec.min) / step);
    const idx = Math.min(totalSteps, Math.floor(u * (totalSteps + 1)));
    return spec.min + idx * step;
  }
  const idx = Math.min(
    spec.choices.length - 1,
    Math.floor(u * spec.choices.length),
  );
  return spec.choices[idx] ?? null;
}

function parameterValueToUnit(
  val: ScalarValue | undefined,
  spec: SearchParameterSpec,
): number | null {
  if (spec.type === 'float') {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    if (spec.max <= spec.min) return 0.5;
    const clamped = Math.min(spec.max, Math.max(spec.min, val));
    if (spec.log && spec.min > 0 && spec.max > 0) {
      return (
        (Math.log(clamped) - Math.log(spec.min)) /
        (Math.log(spec.max) - Math.log(spec.min))
      );
    }
    return (clamped - spec.min) / (spec.max - spec.min);
  }
  if (spec.type === 'int') {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    if (spec.max <= spec.min) return 0.5;
    const clamped = Math.min(spec.max, Math.max(spec.min, val));
    return (clamped - spec.min) / (spec.max - spec.min);
  }
  return null;
}

function computeBandwidth(units: readonly number[]): number {
  const m = units.length;
  if (m < 2) return 0.25;
  const std = Math.max(1e-3, sampleStandardDeviation([...units]));
  const silverman = 1.06 * std * Math.pow(m, -0.2);
  return Math.min(0.4, Math.max(0.05, silverman));
}

function evaluate1dParzenDensity(
  u: number,
  observations: readonly number[],
  sigma: number,
): number {
  const priorWeight = 1 / (observations.length + 1);
  if (observations.length === 0) return 1.0;

  const invSqrt2PiSigma = 1 / (Math.sqrt(2 * Math.PI) * sigma);
  let kernelSum = 0;
  for (const mu of observations) {
    const z = (u - mu) / sigma;
    kernelSum += invSqrt2PiSigma * Math.exp(-0.5 * z * z);
  }
  const obsWeight = 1 / (observations.length + 1);
  return priorWeight * 1.0 + obsWeight * kernelSum;
}

function sampleFrom1dParzen(
  observations: readonly number[],
  sigma: number,
  rng: () => number,
): number {
  if (observations.length === 0 || rng() < 1 / (observations.length + 1)) {
    return rng();
  }
  const idx = Math.floor(rng() * observations.length);
  const mu = observations[idx] ?? 0.5;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = mu + sigma * sampleStandardNormal(rng);
    if (candidate >= 0 && candidate <= 1) return candidate;
  }
  return Math.min(1, Math.max(0, mu + sigma * sampleStandardNormal(rng)));
}

function suggestGridTrial(
  keys: readonly string[],
  searchSpace: SweepSearchSpace,
  trialIndex: number,
): Record<string, ScalarValue> {
  const axes: ScalarValue[][] = keys.map((k) => {
    const spec = searchSpace[k];
    if (spec.type === 'categorical') return [...spec.choices];
    if (spec.type === 'int') {
      const step = spec.step ?? 1;
      const total = Math.floor((spec.max - spec.min) / step) + 1;
      const count = Math.min(total, 20);
      if (count <= 1) return [spec.min];
      if (total <= 20) {
        return Array.from({ length: total }, (_, i) =>
          Math.min(spec.max, spec.min + i * step),
        );
      }
      return Array.from({ length: count }, (_, i) =>
        unitToParameterValue(i / (count - 1), spec),
      );
    }
    return [0, 0.25, 0.5, 0.75, 1].map((u) => unitToParameterValue(u, spec));
  });

  const out: Record<string, ScalarValue> = {};
  let idx = trialIndex;
  for (let d = 0; d < keys.length; d += 1) {
    const axis = axes[d];
    out[keys[d]] = axis[idx % axis.length] ?? null;
    idx = Math.floor(idx / axis.length);
  }
  return out;
}

/**
 * Constant Liar (Ginsbourger et al., 2010) pending-trial repulsion for parallel HPO:
 * assigns pessimistic fantasy objective values to in-flight `running` trials so TPE
 * places pending hyperparameter coordinates inside the bad density g(x), repelling
 * concurrent GPU workers away from identical regions.
 */
export function injectConstantLiarPendingTrials(params: {
  readonly completedRuns: readonly RunSummary[];
  readonly pendingRuns: readonly RunSummary[];
  readonly objectiveKey: string;
  readonly direction: MetricDirection;
}): RunSummary[] {
  if (params.pendingRuns.length === 0) return [...params.completedRuns];
  const validScores = params.completedRuns
    .map((r) => r.summaryMetrics[params.objectiveKey])
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  if (validScores.length === 0) {
    return [...params.completedRuns];
  }

  const liarValue =
    params.direction === 'minimize'
      ? Math.max(...validScores)
      : Math.min(...validScores);

  const fantasies: RunSummary[] = params.pendingRuns.map((run) => ({
    ...run,
    summaryMetrics: {
      ...run.summaryMetrics,
      [params.objectiveKey]: liarValue,
    },
  }));

  return [...params.completedRuns, ...fantasies];
}

/**
 * Suggests the next hyperparameter configuration using Grid, Halton Quasi-Random,
 * or Bayesian Tree-structured Parzen Estimator (TPE).
 */
export function suggestNextSweepTrial(params: {
  searchSpace: SweepSearchSpace;
  completedRuns: readonly RunSummary[];
  pendingRuns?: readonly RunSummary[];
  totalTrialCount: number;
  method: SweepMethod;
  objectiveKey: string;
  direction: MetricDirection;
  nStartupTrials?: number;
  seed?: number;
}): ParamMap {
  const keys = Object.keys(params.searchSpace).sort();
  if (keys.length === 0) return {};

  const trialIndex = Math.max(0, params.totalTrialCount);
  if (params.method === 'grid') {
    return suggestGridTrial(keys, params.searchSpace, trialIndex);
  }

  const effectiveRuns =
    params.pendingRuns && params.pendingRuns.length > 0
      ? injectConstantLiarPendingTrials({
          completedRuns: params.completedRuns,
          pendingRuns: params.pendingRuns,
          objectiveKey: params.objectiveKey,
          direction: params.direction,
        })
      : params.completedRuns;

  const scored = effectiveRuns
    .map((run) => ({
      run,
      score: run.summaryMetrics[params.objectiveKey],
    }))
    .filter(
      (item): item is { run: RunSummary; score: number } =>
        typeof item.score === 'number' && Number.isFinite(item.score),
    );

  const realCompletedCount = params.completedRuns.filter((r) => {
    const val = r.summaryMetrics[params.objectiveKey];
    return typeof val === 'number' && Number.isFinite(val);
  }).length;

  const startupCap = params.nStartupTrials ?? 6;
  if (params.method !== 'bayesian' || realCompletedCount < startupCap) {
    const out: Record<string, ScalarValue> = {};
    for (let d = 0; d < keys.length; d += 1) {
      const prime = HALTON_PRIMES[d % HALTON_PRIMES.length];
      const u = haltonRadicalInverse(trialIndex + 1, prime);
      out[keys[d]] = unitToParameterValue(u, params.searchSpace[keys[d]]);
    }
    return out;
  }

  // Bayesian TPE split into Good (L, top 25%) and Bad (G, remaining 75%)
  scored.sort((a, b) =>
    params.direction === 'minimize' ? a.score - b.score : b.score - a.score,
  );
  const nGood = Math.min(
    scored.length - 1,
    Math.max(2, Math.ceil(scored.length * 0.25)),
  );
  const goodRuns = scored.slice(0, nGood).map((s) => s.run);
  const badRuns = scored.slice(nGood).map((s) => s.run);

  const rng = mulberry32((params.seed ?? 0x5f3759df) + trialIndex * 7919);
  const nCandidates = 64;
  let bestParams: Record<string, ScalarValue> = {};
  let bestLogRatio = Number.NEGATIVE_INFINITY;

  for (let c = 0; c < nCandidates; c += 1) {
    const candidate: Record<string, ScalarValue> = {};
    let logRatio = 0;

    for (const key of keys) {
      const spec = params.searchSpace[key];
      if (spec.type === 'categorical') {
        const kChoices = spec.choices.length;
        const lCounts = spec.choices.map(
          (ch) =>
            goodRuns.filter((r) => r.hyperparameters[key] === ch).length + 1,
        );
        const gCounts = spec.choices.map(
          (ch) =>
            badRuns.filter((r) => r.hyperparameters[key] === ch).length + 1,
        );
        const lTotal = goodRuns.length + kChoices;
        const gTotal = badRuns.length + kChoices;

        let rDraw = rng() * lTotal;
        let chosenIdx = 0;
        for (let i = 0; i < lCounts.length; i += 1) {
          rDraw -= lCounts[i];
          if (rDraw <= 0) {
            chosenIdx = i;
            break;
          }
        }
        candidate[key] = spec.choices[chosenIdx] ?? null;
        const pL = lCounts[chosenIdx] / lTotal;
        const pG = gCounts[chosenIdx] / gTotal;
        logRatio += Math.log(pL / Math.max(1e-12, pG));
      } else {
        const goodUnits = goodRuns
          .map((r) => parameterValueToUnit(r.hyperparameters[key], spec))
          .filter((u): u is number => u !== null);
        const badUnits = badRuns
          .map((r) => parameterValueToUnit(r.hyperparameters[key], spec))
          .filter((u): u is number => u !== null);

        const sigmaL = computeBandwidth(goodUnits);
        const sigmaG = computeBandwidth(badUnits);
        const uStar = sampleFrom1dParzen(goodUnits, sigmaL, rng);
        const lVal = evaluate1dParzenDensity(uStar, goodUnits, sigmaL);
        const gVal = evaluate1dParzenDensity(uStar, badUnits, sigmaG);

        candidate[key] = unitToParameterValue(uStar, spec);
        logRatio += Math.log(Math.max(1e-12, lVal) / Math.max(1e-12, gVal));
      }
    }

    if (logRatio > bestLogRatio) {
      bestLogRatio = logRatio;
      bestParams = candidate;
    }
  }

  return bestParams;
}

/**
 * Evaluates Asynchronous Successive Halving (ASHA) pruning at geometric rungs
 * r_k = minResource * reductionFactor^k.
 */
export function evaluateAshaPruner(params: {
  config: AshaPrunerConfig;
  direction: MetricDirection;
  currentStep: number;
  currentValue: number;
  peerPointsAtStep: ReadonlyArray<{
    readonly step: number;
    readonly value: number;
  }>;
}): AshaPruneDecision {
  const { config, direction, currentStep, currentValue, peerPointsAtStep } =
    params;
  if (
    !config.enabled ||
    !Number.isFinite(currentValue) ||
    currentStep < config.minResource
  ) {
    return { shouldPrune: false, rung: null, threshold: null, peerCount: 0 };
  }
  if (config.maxResource !== undefined && currentStep >= config.maxResource) {
    return { shouldPrune: false, rung: null, threshold: null, peerCount: 0 };
  }

  // Determine the highest ASHA rung <= currentStep
  let rung = config.minResource;
  while (rung * config.reductionFactor <= currentStep) {
    rung *= config.reductionFactor;
  }

  const peers = peerPointsAtStep
    .filter((p) => p.step >= rung && Number.isFinite(p.value))
    .map((p) => p.value);

  if (peers.length < config.reductionFactor) {
    return {
      shouldPrune: false,
      rung,
      threshold: null,
      peerCount: peers.length,
    };
  }

  const sorted = [...peers].sort((a, b) =>
    direction === 'minimize' ? a - b : b - a,
  );
  const keepCount = Math.max(
    1,
    Math.floor(sorted.length / config.reductionFactor),
  );
  const threshold = sorted[keepCount - 1] ?? sorted[0];
  const shouldPrune =
    direction === 'minimize'
      ? currentValue > threshold
      : currentValue < threshold;

  return {
    shouldPrune,
    rung,
    threshold: Number(threshold.toFixed(6)),
    peerCount: peers.length,
  };
}

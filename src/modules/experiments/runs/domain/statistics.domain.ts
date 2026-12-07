// ============================================================================
// Pure Domain: Empirical Statistical Hypothesis Testing & Multi-Seed Inference
// References:
//   - Dror et al. (ACL 2018), "The Hitchhiker's Guide to Testing Statistical
//     Significance in Natural Language Processing"
//   - Agarwal et al. (NeurIPS 2021), "Deep Reinforcement Learning at the Edge
//     of the Statistical Precipice" (IQM & Bootstrap CIs)
// ============================================================================

import type { MetricDirection } from '../../core/types/experiments.type';
import {
  applyHolmBonferroni,
  computeHedgesG,
} from './statistics-effect.domain';

export { applyHolmBonferroni, computeHedgesG };

export type SignificanceTier =
  'ns' | 'p<0.05' | 'p<0.01' | 'insufficient_seeds';

export interface WelchTTestResult {
  readonly tStat: number;
  readonly degreesOfFreedom: number;
  readonly pValue: number;
}

export interface BootstrapDeltaResult {
  readonly meanDelta: number;
  readonly ci95Low: number;
  readonly ci95High: number;
  readonly pBootstrap: number;
}

export interface SeedGroupStatisticalComparison {
  readonly metricKey: string;
  readonly direction: MetricDirection;
  readonly baselineMean: number;
  readonly baselineStd: number;
  readonly baselineN: number;
  readonly candidateMean: number;
  readonly candidateStd: number;
  readonly candidateIqm: number;
  readonly candidateN: number;
  readonly meanDelta: number;
  readonly ci95Low: number | null;
  readonly ci95High: number | null;
  readonly welchT: number | null;
  readonly welchDf: number | null;
  readonly pValue: number | null;
  readonly adjustedPValue?: number | null;
  readonly adjustedSignificanceTier?: SignificanceTier;
  readonly hedgesG?: number | null;
  readonly mannWhitneyU: number | null;
  readonly isImprovement: boolean;
  readonly isSignificant: boolean;
  readonly significanceTier: SignificanceTier;
}

const LANCZOS_COEFFS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
] as const;

function lnGamma(z: number): number {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  }
  const x = z - 1;
  let a = LANCZOS_COEFFS[0];
  const t = x + 7.5;
  for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
    a += LANCZOS_COEFFS[i] / (x + i);
  }
  return (
    0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a)
  );
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 3e-12;
  const fpMin = 1e-30;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIter; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

/**
 * Regularized incomplete beta function I_x(a, b) via Lentz's continued fraction.
 */
export function regularizedIncompleteBeta(
  x: number,
  a: number,
  b: number,
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    lnGamma(a + b) -
      lnGamma(a) -
      lnGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(a, b, x)) / a;
  }
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

function sampleMeanAndVar(xs: readonly number[]): {
  mean: number;
  variance: number;
} {
  const n = xs.length;
  if (n === 0) return { mean: 0, variance: 0 };
  const mean = xs.reduce((acc, v) => acc + v, 0) / n;
  if (n < 2) return { mean, variance: 0 };
  const variance =
    xs.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (n - 1);
  return { mean, variance };
}

/**
 * Computes Interquartile Mean (IQM) across sorted seed evaluations (Agarwal et al., 2021).
 */
export function computeInterquartileMean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length < 4) {
    return Number(
      (sorted.reduce((acc, x) => acc + x, 0) / sorted.length).toFixed(6),
    );
  }
  const low = sorted.length * 0.25;
  const high = sorted.length * 0.75;
  const lowIdx = Math.floor(low);
  const highIdx = Math.ceil(high) - 1;

  let weightedSum = 0;
  let totalWeight = 0;
  for (let i = lowIdx; i <= highIdx; i += 1) {
    const leftBound = Math.max(i, low);
    const rightBound = Math.min(i + 1, high);
    const weight = Math.max(0, rightBound - leftBound);
    weightedSum += sorted[i] * weight;
    totalWeight += weight;
  }
  return Number(
    (totalWeight > 0 ? weightedSum / totalWeight : sorted[0]).toFixed(6),
  );
}

/**
 * Exact two-tailed Welch's unequal-variances t-test.
 */
export function computeWelchTTest(
  candidate: readonly number[],
  baseline: readonly number[],
): WelchTTestResult | null {
  const n1 = candidate.length;
  const n2 = baseline.length;
  if (n1 < 2 || n2 < 2) return null;

  const s1 = sampleMeanAndVar(candidate);
  const s2 = sampleMeanAndVar(baseline);
  const v1 = s1.variance / n1;
  const v2 = s2.variance / n2;
  const seSq = v1 + v2;

  if (seSq <= 1e-18) {
    if (Math.abs(s1.mean - s2.mean) <= 1e-12) {
      return { tStat: 0, degreesOfFreedom: n1 + n2 - 2, pValue: 1 };
    }
    return {
      tStat: s1.mean > s2.mean ? 1e6 : -1e6,
      degreesOfFreedom: n1 + n2 - 2,
      pValue: 0,
    };
  }

  const tStat = (s1.mean - s2.mean) / Math.sqrt(seSq);
  const denom = (v1 * v1) / (n1 - 1) + (v2 * v2) / (n2 - 1);
  const df = denom > 0 ? (seSq * seSq) / denom : n1 + n2 - 2;
  const x = df / (df + tStat * tStat);
  const pValue = Math.min(
    1,
    Math.max(0, regularizedIncompleteBeta(x, df / 2, 0.5)),
  );

  return {
    tStat: Number(tStat.toFixed(6)),
    degreesOfFreedom: Number(df.toFixed(4)),
    pValue: Number(pValue.toFixed(8)),
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic non-parametric Bootstrap 95% CI on mean difference (candidate - baseline).
 */
export function computeBootstrapDeltaCi(
  candidate: readonly number[],
  baseline: readonly number[],
  resamples = 2000,
  seed = 42,
): BootstrapDeltaResult | null {
  const n1 = candidate.length;
  const n2 = baseline.length;
  if (n1 < 2 || n2 < 2) return null;

  const s1 = sampleMeanAndVar(candidate);
  const s2 = sampleMeanAndVar(baseline);
  const observedDelta = s1.mean - s2.mean;

  const rng = mulberry32(seed);
  const deltas: number[] = new Array(resamples);
  let nonPositive = 0;
  let nonNegative = 0;

  for (let b = 0; b < resamples; b += 1) {
    let sum1 = 0;
    for (let i = 0; i < n1; i += 1) {
      sum1 += candidate[Math.floor(rng() * n1)];
    }
    let sum2 = 0;
    for (let j = 0; j < n2; j += 1) {
      sum2 += baseline[Math.floor(rng() * n2)];
    }
    const d = sum1 / n1 - sum2 / n2;
    deltas[b] = d;
    if (d <= 0) nonPositive += 1;
    if (d >= 0) nonNegative += 1;
  }

  deltas.sort((a, b) => a - b);
  const lowIdx = Math.max(0, Math.floor(resamples * 0.025));
  const highIdx = Math.min(resamples - 1, Math.ceil(resamples * 0.975) - 1);
  const pTwoSided = Math.min(
    1,
    (2 * Math.min(nonPositive, nonNegative)) / resamples,
  );

  return {
    meanDelta: Number(observedDelta.toFixed(6)),
    ci95Low: Number(deltas[lowIdx].toFixed(6)),
    ci95High: Number(deltas[highIdx].toFixed(6)),
    pBootstrap: Number(pTwoSided.toFixed(6)),
  };
}

export function computeMannWhitneyU(
  candidate: readonly number[],
  baseline: readonly number[],
): number | null {
  if (candidate.length === 0 || baseline.length === 0) return null;
  let u = 0;
  for (const x of candidate) {
    for (const y of baseline) {
      if (x > y) u += 1;
      else if (x === y) u += 0.5;
    }
  }
  return Number(u.toFixed(4));
}

/**
 * Full multi-seed inferential comparison with conservative Dror et al. n >= 3 guardrail.
 */
export function compareSeedDistributions(params: {
  metricKey: string;
  direction: MetricDirection;
  candidateValues: readonly number[];
  baselineValues: readonly number[];
}): SeedGroupStatisticalComparison {
  const cStats = sampleMeanAndVar(params.candidateValues);
  const bStats = sampleMeanAndVar(params.baselineValues);
  const meanDelta = Number((cStats.mean - bStats.mean).toFixed(6));
  const isImprovement =
    params.direction === 'minimize' ? meanDelta < 0 : meanDelta > 0;
  const candidateIqm = computeInterquartileMean(params.candidateValues);
  const mannWhitneyU = computeMannWhitneyU(
    params.candidateValues,
    params.baselineValues,
  );

  if (params.candidateValues.length < 3 || params.baselineValues.length < 3) {
    return {
      metricKey: params.metricKey,
      direction: params.direction,
      baselineMean: Number(bStats.mean.toFixed(6)),
      baselineStd: Number(Math.sqrt(bStats.variance).toFixed(6)),
      baselineN: params.baselineValues.length,
      candidateMean: Number(cStats.mean.toFixed(6)),
      candidateStd: Number(Math.sqrt(cStats.variance).toFixed(6)),
      candidateIqm,
      candidateN: params.candidateValues.length,
      meanDelta,
      ci95Low: null,
      ci95High: null,
      welchT: null,
      welchDf: null,
      pValue: null,
      adjustedPValue: null,
      adjustedSignificanceTier: 'insufficient_seeds',
      hedgesG: computeHedgesG(params.candidateValues, params.baselineValues),
      mannWhitneyU,
      isImprovement,
      isSignificant: false,
      significanceTier: 'insufficient_seeds',
    };
  }

  const welch = computeWelchTTest(
    params.candidateValues,
    params.baselineValues,
  );
  const boot = computeBootstrapDeltaCi(
    params.candidateValues,
    params.baselineValues,
  );
  const pVal = welch?.pValue ?? null;
  const ciExcludesZero = boot ? boot.ci95Low > 0 || boot.ci95High < 0 : false;
  const isSig01 = pVal !== null && pVal < 0.01 && ciExcludesZero;
  const isSig05 = pVal !== null && pVal < 0.05 && ciExcludesZero;

  const tier: SignificanceTier = isSig01 ? 'p<0.01' : isSig05 ? 'p<0.05' : 'ns';

  return {
    metricKey: params.metricKey,
    direction: params.direction,
    baselineMean: Number(bStats.mean.toFixed(6)),
    baselineStd: Number(Math.sqrt(bStats.variance).toFixed(6)),
    baselineN: params.baselineValues.length,
    candidateMean: Number(cStats.mean.toFixed(6)),
    candidateStd: Number(Math.sqrt(cStats.variance).toFixed(6)),
    candidateIqm,
    candidateN: params.candidateValues.length,
    meanDelta,
    ci95Low: boot?.ci95Low ?? null,
    ci95High: boot?.ci95High ?? null,
    welchT: welch?.tStat ?? null,
    welchDf: welch?.degreesOfFreedom ?? null,
    pValue: pVal,
    adjustedPValue: pVal,
    adjustedSignificanceTier: tier,
    hedgesG: computeHedgesG(params.candidateValues, params.baselineValues),
    mannWhitneyU,
    isImprovement,
    isSignificant: isImprovement && (isSig05 || isSig01),
    significanceTier: tier,
  };
}

export function buildGroupStatisticalTests(params: {
  seedBuckets: ReadonlyArray<{
    readonly groupKey: string;
    readonly runIds: readonly string[];
    readonly valuesByMetric: Readonly<Record<string, readonly number[]>>;
  }>;
  baselineRunId: string | null;
  metricKeys: readonly string[];
  metricDirections: Readonly<Record<string, MetricDirection>>;
}): Readonly<
  Record<string, Readonly<Record<string, SeedGroupStatisticalComparison>>>
> {
  if (params.seedBuckets.length < 2) return {};
  const baselineBucket =
    (params.baselineRunId
      ? params.seedBuckets.find((b) => b.runIds.includes(params.baselineRunId!))
      : undefined) ?? params.seedBuckets[0];
  if (!baselineBucket) return {};

  const out: Record<
    string,
    Record<string, SeedGroupStatisticalComparison>
  > = {};
  for (const bucket of params.seedBuckets) {
    if (bucket.groupKey === baselineBucket.groupKey) continue;
    const byMetric: Record<string, SeedGroupStatisticalComparison> = {};
    for (const key of params.metricKeys) {
      const candVals = bucket.valuesByMetric[key] ?? [];
      const baseVals = baselineBucket.valuesByMetric[key] ?? [];
      if (candVals.length === 0 || baseVals.length === 0) continue;
      byMetric[key] = compareSeedDistributions({
        metricKey: key,
        direction: params.metricDirections[key] ?? 'maximize',
        candidateValues: candVals,
        baselineValues: baseVals,
      });
    }
    if (Object.keys(byMetric).length > 0) {
      out[bucket.groupKey] = byMetric;
    }
  }

  // Apply Holm-Bonferroni step-down FWER adjustment across all candidate groups per metric
  for (const key of params.metricKeys) {
    const rawMap: Record<string, number | null> = {};
    for (const [groupKey, byMetric] of Object.entries(out)) {
      if (byMetric[key]) {
        rawMap[groupKey] = byMetric[key].pValue;
      }
    }
    if (Object.keys(rawMap).length < 2) continue;
    const adjustedMap = applyHolmBonferroni(rawMap);
    for (const [groupKey, adjP] of Object.entries(adjustedMap)) {
      const prev = out[groupKey]?.[key];
      if (!prev) continue;
      if (prev.significanceTier === 'insufficient_seeds') continue;
      const ciExcludesZero =
        prev.ci95Low !== null &&
        prev.ci95High !== null &&
        (prev.ci95Low > 0 || prev.ci95High < 0);
      const adjTier: SignificanceTier =
        adjP !== null && adjP < 0.01 && ciExcludesZero
          ? 'p<0.01'
          : adjP !== null && adjP < 0.05 && ciExcludesZero
            ? 'p<0.05'
            : 'ns';
      out[groupKey][key] = {
        ...prev,
        adjustedPValue: adjP,
        adjustedSignificanceTier: adjTier,
      };
    }
  }

  return out;
}

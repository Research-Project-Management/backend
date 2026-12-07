// ============================================================================
// Pure Domain: NeurIPS `rliable` Multi-Benchmark Aggregation
// Stratified Bootstrap Interquartile Mean (IQM), Optimality Gap, & Performance Profiles
// Reference: Agarwal et al. (NeurIPS 2021), Deep Reinforcement Learning at the Edge of the Statistical Precipice
// ============================================================================

import { mean, median, quantileSorted } from 'simple-statistics';
import { createSeededPrng } from '../../core/domain/prng.domain';
import type { MetricDirection } from '../../core/types/experiments.type';
import { computeInterquartileMean } from './statistics.domain';

export interface BenchmarkRunRecord {
  readonly runId: string;
  readonly methodName: string;
  readonly benchmarkName: string;
  readonly score: number;
  readonly isBaseline?: boolean;
}

export interface RliableMethodAggregate {
  readonly methodName: string;
  readonly benchmarkCount: number;
  readonly totalRuns: number;
  readonly iqm: number;
  readonly iqmCi95Low: number;
  readonly iqmCi95High: number;
  readonly meanNormalized: number;
  readonly medianNormalized: number;
  readonly optimalityGap: number;
  readonly probabilityOfImprovementVsBaseline: number;
  readonly performanceProfile: ReadonlyArray<{
    readonly tau: number;
    readonly fractionAbove: number;
  }>;
}

export interface RliableMultiBenchmarkReport {
  readonly benchmarks: readonly string[];
  readonly baselineMethod: string | null;
  readonly methods: readonly RliableMethodAggregate[];
}

const DEFAULT_PROFILE_TAUS = [0.5, 0.75, 0.9, 1.0, 1.05, 1.1, 1.25, 1.5, 2.0];

/**
 * Normalizes a raw score relative to the benchmark's baseline mean so that
 * `1.0` equals baseline parity and `> 1.0` strictly denotes improvement across
 * both `maximize` and `minimize` metrics.
 */
function normalizeToBaselineRatio(
  score: number,
  baselineMean: number,
  direction: MetricDirection,
): number {
  const denom = Math.abs(baselineMean) > 1e-9 ? Math.abs(baselineMean) : 1;
  if (direction === 'minimize') {
    const safeScore = Math.abs(score) > 1e-9 ? Math.abs(score) : 1e-9;
    return baselineMean > 0 && score > 0
      ? baselineMean / safeScore
      : 1 + (baselineMean - score) / denom;
  }
  return baselineMean > 0 ? score / denom : 1 + (score - baselineMean) / denom;
}

export function computeRliableMultiBenchmarkReport(params: {
  readonly records: readonly BenchmarkRunRecord[];
  readonly direction?: MetricDirection;
  readonly baselineMethod?: string;
  readonly bootstrapIterations?: number;
  readonly seed?: number;
}): RliableMultiBenchmarkReport {
  const valid = params.records.filter((r) => Number.isFinite(r.score));
  if (valid.length === 0) {
    return { benchmarks: [], baselineMethod: null, methods: [] };
  }

  const direction = params.direction ?? 'maximize';
  const benchmarks = Array.from(
    new Set(valid.map((r) => r.benchmarkName.trim() || 'default')),
  ).sort((a, b) => a.localeCompare(b));

  const explicitBaseline =
    params.baselineMethod?.trim() ||
    valid.find((r) => r.isBaseline)?.methodName ||
    valid[0]?.methodName ||
    null;

  // Compute baseline reference mean per benchmark
  const baselineMeanByBench = new Map<string, number>();
  for (const bench of benchmarks) {
    const benchRows = valid.filter(
      (r) => (r.benchmarkName.trim() || 'default') === bench,
    );
    const baseRows = explicitBaseline
      ? benchRows.filter((r) => r.methodName === explicitBaseline)
      : [];
    const refScores = (baseRows.length > 0 ? baseRows : benchRows).map(
      (r) => r.score,
    );
    baselineMeanByBench.set(bench, mean(refScores));
  }

  // Group normalized scores by method -> benchmark -> number[]
  const byMethod = new Map<string, Map<string, number[]>>();
  for (const r of valid) {
    const bench = r.benchmarkName.trim() || 'default';
    const baseMean = baselineMeanByBench.get(bench) ?? 1;
    const normScore = normalizeToBaselineRatio(r.score, baseMean, direction);

    let methodMap = byMethod.get(r.methodName);
    if (!methodMap) {
      methodMap = new Map<string, number[]>();
      byMethod.set(r.methodName, methodMap);
    }
    const list = methodMap.get(bench) ?? [];
    list.push(normScore);
    methodMap.set(bench, list);
  }

  const baselineMap = explicitBaseline ? byMethod.get(explicitBaseline) : null;
  const iters = Math.min(
    2000,
    Math.max(200, params.bootstrapIterations ?? 800),
  );
  const rng = createSeededPrng(params.seed ?? 20261207);

  const aggregates: RliableMethodAggregate[] = [];

  for (const [methodName, benchMap] of byMethod) {
    const allScores: number[] = [];
    const strata: number[][] = [];
    for (const [, scores] of benchMap) {
      allScores.push(...scores);
      strata.push(scores);
    }
    if (allScores.length === 0) continue;

    const iqm = computeInterquartileMean(allScores);
    const meanNorm = mean(allScores);
    const medianNorm = median(allScores);
    // Optimality gap vs gamma = 1.0 (baseline parity / target ceiling)
    const optimalityGap = mean(allScores.map((s) => Math.max(0, 1 - s)));

    // Stratified Bootstrap across benchmarks
    const bootIqms: number[] = new Array(iters);
    for (let b = 0; b < iters; b += 1) {
      const resampled: number[] = [];
      for (const stratum of strata) {
        const k = stratum.length;
        for (let i = 0; i < k; i += 1) {
          resampled.push(stratum[Math.floor(rng() * k)]);
        }
      }
      bootIqms[b] = computeInterquartileMean(resampled);
    }
    bootIqms.sort((a, b) => a - b);
    const ciLow = quantileSorted(bootIqms, 0.025);
    const ciHigh = quantileSorted(bootIqms, 0.975);

    // Probability of Improvement P(X > Y) averaged across shared benchmarks (Mann-Whitney kernel)
    let poiSum = 0;
    let poiBenchCount = 0;
    if (baselineMap && methodName !== explicitBaseline) {
      for (const [bench, candScores] of benchMap) {
        const baseScores = baselineMap.get(bench);
        if (!baseScores || baseScores.length === 0) continue;
        let wins = 0;
        for (const x of candScores) {
          for (const y of baseScores) {
            if (x > y + 1e-12) wins += 1;
            else if (Math.abs(x - y) <= 1e-12) wins += 0.5;
          }
        }
        poiSum += wins / (candScores.length * baseScores.length);
        poiBenchCount += 1;
      }
    }
    const poi =
      methodName === explicitBaseline
        ? 0.5
        : poiBenchCount > 0
          ? poiSum / poiBenchCount
          : 0.5;

    const performanceProfile = DEFAULT_PROFILE_TAUS.map((tau) => {
      const above = allScores.filter((s) => s >= tau).length;
      return {
        tau,
        fractionAbove: Number((above / allScores.length).toFixed(4)),
      };
    });

    aggregates.push({
      methodName,
      benchmarkCount: benchMap.size,
      totalRuns: allScores.length,
      iqm: Number(iqm.toFixed(4)),
      iqmCi95Low: Number(ciLow.toFixed(4)),
      iqmCi95High: Number(ciHigh.toFixed(4)),
      meanNormalized: Number(meanNorm.toFixed(4)),
      medianNormalized: Number(medianNorm.toFixed(4)),
      optimalityGap: Number(optimalityGap.toFixed(4)),
      probabilityOfImprovementVsBaseline: Number(poi.toFixed(4)),
      performanceProfile,
    });
  }

  aggregates.sort(
    (a, b) => b.iqm - a.iqm || a.methodName.localeCompare(b.methodName),
  );

  return {
    benchmarks,
    baselineMethod: explicitBaseline,
    methods: aggregates,
  };
}

// ============================================================================
// Pure Domain: Compare Runs, Welford Stats, Ablation & Pareto Frontier
// ============================================================================

import type {
  MetricDirection,
  ParamMap,
  RunId,
  RunSummary,
  ScalarValue,
} from '../../core/types/experiments.type';
import { resolveMetricDirection } from './metric-direction.domain';
import {
  buildGroupStatisticalTests,
  type SeedGroupStatisticalComparison,
} from './statistics.domain';
import {
  WelfordOnlineStats,
  type WelfordMetricStats,
} from './statistics-effect.domain';

export type { WelfordMetricStats };

const SEED_PARAM_KEYS: ReadonlySet<string> = new Set([
  'seed',
  'random_seed',
  'trial_id',
]);

function round6(val: number): number {
  return Number(val.toFixed(6));
}

function round4(val: number): number {
  return Number(val.toFixed(4));
}

export interface ComparisonMatrixCell {
  readonly value: number | null;
  readonly deltaAbs: number | null;
  readonly deltaPct: number | null;
  readonly rank: number | null;
  readonly isBest: boolean;
  readonly isSecondBest: boolean;
}

export interface MetricColumnSummary {
  readonly key: string;
  readonly direction: MetricDirection;
  readonly bestRunId: RunId | null;
  readonly secondBestRunId: RunId | null;
  readonly bestValue: number | null;
  readonly secondBestValue: number | null;
  readonly stats: WelfordMetricStats | null;
}

export interface SeedGroupSummary {
  readonly groupKey: string;
  readonly hyperparameters: ParamMap;
  readonly runIds: readonly RunId[];
  readonly n: number;
  readonly metrics: Readonly<Record<string, WelfordMetricStats>>;
  readonly significance?: Readonly<
    Record<string, SeedGroupStatisticalComparison>
  >;
}

export interface ParamDiffRow {
  readonly key: string;
  readonly values: Readonly<Record<string, ScalarValue | undefined>>;
  readonly differs: boolean;
}

export interface MetricDeltaRow {
  readonly runId: RunId;
  readonly name: string;
  readonly isBaseline: boolean;
  readonly isSota: boolean;
  readonly metrics: Readonly<Record<string, number | null>>;
  readonly deltas: Readonly<Record<string, number | null>>;
  readonly cells: Readonly<Record<string, ComparisonMatrixCell>>;
  readonly changedParams: readonly string[];
  readonly ablationFactor: string;
  readonly isParetoOptimal: boolean;
}

export interface CompareRunsOptions {
  readonly baselineRunId?: string;
  readonly metricDirections?: Readonly<Record<string, MetricDirection>>;
  readonly objectiveKeys?: readonly string[];
}

export interface CompareRunsResult {
  readonly baselineRunId: RunId | null;
  readonly metricKeys: readonly string[];
  readonly metricDirections: Readonly<Record<string, MetricDirection>>;
  readonly bestRunIds: Readonly<Record<string, RunId | null>>;
  readonly secondBestRunIds: Readonly<Record<string, RunId | null>>;
  readonly metricColumns: Readonly<Record<string, MetricColumnSummary>>;
  readonly rows: readonly MetricDeltaRow[];
  readonly paramDiffs: readonly ParamDiffRow[];
  readonly seedGroups: readonly SeedGroupSummary[];
  readonly paretoOptimalRunIds: readonly RunId[];
}

function isBetter(
  candidate: number,
  reference: number,
  direction: MetricDirection,
): boolean {
  return direction === 'minimize'
    ? candidate < reference
    : candidate > reference;
}

function isAtLeastAsGood(
  candidate: number,
  reference: number,
  direction: MetricDirection,
): boolean {
  return direction === 'minimize'
    ? candidate <= reference
    : candidate >= reference;
}

function extractNonSeedParams(params: ParamMap): ParamMap {
  const clean: Record<string, ScalarValue> = {};
  const sortedKeys = Object.keys(params)
    .filter((k) => !SEED_PARAM_KEYS.has(k.toLowerCase()))
    .sort();
  for (const k of sortedKeys) {
    clean[k] = params[k];
  }
  return clean;
}

export function computeParetoFrontier(
  runs: readonly RunSummary[],
  objectiveKeys: readonly string[],
  metricDirections?: Readonly<Record<string, MetricDirection>>,
): readonly RunId[] {
  if (runs.length === 0 || objectiveKeys.length === 0) {
    return [];
  }

  const directions: Record<string, MetricDirection> = {};
  for (const key of objectiveKeys) {
    directions[key] = resolveMetricDirection(key, metricDirections);
  }

  const candidates = runs.filter((r) =>
    objectiveKeys.every((k) => {
      const v = r.summaryMetrics[k];
      return typeof v === 'number' && Number.isFinite(v);
    }),
  );

  const frontier: RunId[] = [];
  for (const b of candidates) {
    let dominated = false;
    for (const a of candidates) {
      if (a.id === b.id) continue;
      let atLeastAsGoodAll = true;
      let strictlyBetterAny = false;

      for (const key of objectiveKeys) {
        const valA = a.summaryMetrics[key];
        const valB = b.summaryMetrics[key];
        const hasA = typeof valA === 'number' && Number.isFinite(valA);
        const hasB = typeof valB === 'number' && Number.isFinite(valB);

        if (hasB && !hasA) {
          atLeastAsGoodAll = false;
          break;
        }
        if (hasA && !hasB) {
          strictlyBetterAny = true;
          continue;
        }
        if (hasA && hasB) {
          const dir = directions[key];
          if (!isAtLeastAsGood(valA, valB, dir)) {
            atLeastAsGoodAll = false;
            break;
          }
          if (isBetter(valA, valB, dir)) {
            strictlyBetterAny = true;
          }
        }
      }

      if (atLeastAsGoodAll && strictlyBetterAny) {
        dominated = true;
        break;
      }
    }
    if (!dominated) {
      frontier.push(b.id);
    }
  }

  return frontier;
}

export function computeExperimentComparisonMatrix(
  runs: readonly RunSummary[],
  options: CompareRunsOptions = {},
): CompareRunsResult {
  const baseline =
    (options.baselineRunId
      ? runs.find((r) => r.id === options.baselineRunId)
      : undefined) ??
    runs.find((r) => r.isBaseline) ??
    runs[0] ??
    null;
  const metricKeySet = new Set<string>();
  const paramKeySet = new Set<string>();

  for (const run of runs) {
    for (const k of Object.keys(run.summaryMetrics)) metricKeySet.add(k);
    for (const k of Object.keys(run.hyperparameters)) paramKeySet.add(k);
  }

  const metricKeys = Array.from(metricKeySet).sort();
  const metricDirections: Record<string, MetricDirection> = {};
  const welfordByMetric: Record<string, WelfordOnlineStats> = {};
  const entriesByMetric: Record<
    string,
    Array<{ runId: RunId; value: number }>
  > = {};

  for (const key of metricKeys) {
    metricDirections[key] = resolveMetricDirection(
      key,
      options.metricDirections,
    );
    welfordByMetric[key] = new WelfordOnlineStats();
    entriesByMetric[key] = [];
  }

  const seedBuckets = new Map<
    string,
    {
      hyperparameters: ParamMap;
      runIds: RunId[];
      welford: Map<string, WelfordOnlineStats>;
    }
  >();

  for (const run of runs) {
    const nonSeedParams = extractNonSeedParams(run.hyperparameters);
    const sig = JSON.stringify(nonSeedParams);
    let bucket = seedBuckets.get(sig);
    if (!bucket) {
      bucket = {
        hyperparameters: nonSeedParams,
        runIds: [],
        welford: new Map<string, WelfordOnlineStats>(),
      };
      seedBuckets.set(sig, bucket);
    }
    bucket.runIds.push(run.id);

    for (const key of metricKeys) {
      const val = run.summaryMetrics[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        welfordByMetric[key].push(val);
        entriesByMetric[key].push({ runId: run.id, value: val });

        let groupAcc = bucket.welford.get(key);
        if (!groupAcc) {
          groupAcc = new WelfordOnlineStats();
          bucket.welford.set(key, groupAcc);
        }
        groupAcc.push(val);
      }
    }
  }

  const bestRunIds: Record<string, RunId | null> = {};
  const secondBestRunIds: Record<string, RunId | null> = {};
  const metricColumns: Record<string, MetricColumnSummary> = {};
  const rankByMetricRun: Record<string, Map<RunId, number>> = {};

  for (const key of metricKeys) {
    const dir = metricDirections[key];
    const sorted = [...entriesByMetric[key]].sort((a, b) =>
      dir === 'minimize' ? a.value - b.value : b.value - a.value,
    );

    const distinctValues: number[] = [];
    for (const item of sorted) {
      if (
        distinctValues.length === 0 ||
        distinctValues[distinctValues.length - 1] !== item.value
      ) {
        distinctValues.push(item.value);
      }
    }

    const bestValue = distinctValues[0] ?? null;
    const secondBestValue = distinctValues[1] ?? null;
    const bestRunId = sorted[0]?.runId ?? null;
    const secondBestEntry =
      secondBestValue !== null
        ? sorted.find((e) => e.value === secondBestValue)
        : undefined;
    const secondBestRunId = secondBestEntry?.runId ?? null;

    const rankMap = new Map<RunId, number>();
    let currentRank = 1;
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i].value !== sorted[i - 1].value) {
        currentRank = i + 1;
      }
      rankMap.set(sorted[i].runId, currentRank);
    }

    rankByMetricRun[key] = rankMap;
    bestRunIds[key] = bestRunId;
    secondBestRunIds[key] = secondBestRunId;
    metricColumns[key] = {
      key,
      direction: dir,
      bestRunId,
      secondBestRunId,
      bestValue,
      secondBestValue,
      stats: welfordByMetric[key].finalize(),
    };
  }

  const objectiveKeys =
    options.objectiveKeys && options.objectiveKeys.length > 0
      ? options.objectiveKeys
      : metricKeys;
  const paretoOptimalRunIds = computeParetoFrontier(
    runs,
    objectiveKeys,
    options.metricDirections,
  );
  const paretoSet = new Set<RunId>(paretoOptimalRunIds);

  const baselineNonSeed = baseline
    ? extractNonSeedParams(baseline.hyperparameters)
    : {};

  const rows: MetricDeltaRow[] = runs.map((run) => {
    const metrics: Record<string, number | null> = {};
    const deltas: Record<string, number | null> = {};
    const cells: Record<string, ComparisonMatrixCell> = {};

    for (const key of metricKeys) {
      const current =
        typeof run.summaryMetrics[key] === 'number' &&
        Number.isFinite(run.summaryMetrics[key])
          ? run.summaryMetrics[key]
          : null;
      const baseVal =
        baseline &&
        typeof baseline.summaryMetrics[key] === 'number' &&
        Number.isFinite(baseline.summaryMetrics[key])
          ? baseline.summaryMetrics[key]
          : null;

      const deltaAbs =
        current !== null && baseVal !== null && run.id !== baseline?.id
          ? round6(current - baseVal)
          : null;
      const deltaPct =
        deltaAbs !== null && baseVal !== null && baseVal !== 0
          ? round4(((current! - baseVal) / Math.abs(baseVal)) * 100)
          : null;

      const col = metricColumns[key];
      const isBest =
        current !== null && col.bestValue !== null && current === col.bestValue;
      const isSecondBest =
        current !== null &&
        !isBest &&
        col.secondBestValue !== null &&
        current === col.secondBestValue;

      metrics[key] = current;
      deltas[key] = deltaAbs;
      cells[key] = {
        value: current,
        deltaAbs,
        deltaPct,
        rank: rankByMetricRun[key].get(run.id) ?? null,
        isBest,
        isSecondBest,
      };
    }

    let changedParams: string[] = [];
    let ablationFactor = 'baseline';
    if (baseline && run.id !== baseline.id) {
      const runNonSeed = extractNonSeedParams(run.hyperparameters);
      const allNonSeedKeys = Array.from(
        new Set([...Object.keys(baselineNonSeed), ...Object.keys(runNonSeed)]),
      ).sort();
      changedParams = allNonSeedKeys.filter(
        (k) => (runNonSeed[k] ?? null) !== (baselineNonSeed[k] ?? null),
      );
      if (changedParams.length === 0) {
        ablationFactor = 'baseline';
      } else if (changedParams.length === 1) {
        ablationFactor = changedParams[0];
      } else {
        ablationFactor = 'multi_factor';
      }
    }

    return {
      runId: run.id,
      name: run.name,
      isBaseline: run.isBaseline,
      isSota: run.isSota,
      metrics,
      deltas,
      cells,
      changedParams,
      ablationFactor,
      isParetoOptimal: paretoSet.has(run.id),
    };
  });

  const paramDiffs: ParamDiffRow[] = Array.from(paramKeySet)
    .sort()
    .map((key) => {
      const values: Record<string, ScalarValue | undefined> = {};
      const distinct = new Set<string>();
      for (const run of runs) {
        const val = run.hyperparameters[key];
        values[run.id] = val;
        distinct.add(JSON.stringify(val ?? null));
      }
      return { key, values, differs: distinct.size > 1 };
    });

  const rawSeedGroupInputs = Array.from(seedBuckets.entries()).map(
    ([groupKey, bucket]) => {
      const valuesByMetric: Record<string, number[]> = {};
      for (const key of metricKeys) {
        valuesByMetric[key] = runs
          .filter((r) => bucket.runIds.includes(r.id))
          .map((r) => r.summaryMetrics[key])
          .filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v),
          );
      }
      return { groupKey, runIds: bucket.runIds, valuesByMetric };
    },
  );
  const sigByGroup = buildGroupStatisticalTests({
    seedBuckets: rawSeedGroupInputs,
    baselineRunId: baseline?.id ?? null,
    metricKeys,
    metricDirections,
  });

  const seedGroups: SeedGroupSummary[] = [];
  for (const [groupKey, bucket] of seedBuckets.entries()) {
    if (bucket.runIds.length < 2) continue;
    const groupMetrics: Record<string, WelfordMetricStats> = {};
    for (const [metricKey, acc] of bucket.welford.entries()) {
      const stats = acc.finalize();
      if (stats) groupMetrics[metricKey] = stats;
    }
    seedGroups.push({
      groupKey,
      hyperparameters: bucket.hyperparameters,
      runIds: bucket.runIds,
      n: bucket.runIds.length,
      metrics: groupMetrics,
      ...(sigByGroup[groupKey] ? { significance: sigByGroup[groupKey] } : {}),
    });
  }

  return {
    baselineRunId: baseline?.id ?? null,
    metricKeys,
    metricDirections,
    bestRunIds,
    secondBestRunIds,
    metricColumns,
    rows,
    paramDiffs,
    seedGroups,
    paretoOptimalRunIds,
  };
}

export function compareRuns(
  runs: readonly RunSummary[],
  options: CompareRunsOptions = {},
): CompareRunsResult {
  return computeExperimentComparisonMatrix(runs, options);
}

export function findBestSweepRun(
  runs: readonly RunSummary[],
  objectiveKey: string,
  direction: MetricDirection,
): { readonly bestRunId: RunId; readonly bestValue: number } | null {
  let best: { runId: RunId; value: number } | null = null;
  for (const run of runs) {
    const val = run.summaryMetrics[objectiveKey];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    if (!best || isBetter(val, best.value, direction)) {
      best = { runId: run.id, value: val };
    }
  }
  return best ? { bestRunId: best.runId, bestValue: best.value } : null;
}

export function extractCommonParamDiffs(
  runs: readonly RunSummary[],
): readonly ParamMap[] {
  return runs.map((r) => r.hyperparameters);
}

// ============================================================================
// Pure Domain: Multi-Run Step × (RunId × MetricKey) Matrix & Series Summaries
// ============================================================================

import { asRunId, type RunId } from '../../core/types/experiments.type';
import { downsampleLttb } from './lttb.domain';

export interface RawRunMetricPoint {
  readonly runId: string;
  readonly key: string;
  readonly step: number;
  readonly value: number;
}

export interface RunMetricSeriesSummary {
  readonly min: number;
  readonly max: number;
  readonly lastValue: number;
  readonly lastStep: number;
  readonly count: number;
}

export interface MetricsMatrixStepRow {
  readonly step: number;
  readonly values: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface BatchRunMetricsMatrix {
  readonly runIds: readonly RunId[];
  readonly metricKeys: readonly string[];
  readonly steps: readonly MetricsMatrixStepRow[];
  readonly summaries: Readonly<
    Record<string, Readonly<Record<string, RunMetricSeriesSummary>>>
  >;
}

interface MutableSeriesSummary {
  min: number;
  max: number;
  lastValue: number;
  lastStep: number;
  count: number;
}

/**
 * Single-pass O(P + S log S) projection building a dense-addressable
 * Step × (RunId × MetricKey) matrix and per-run metric summaries from
 * batched metric rows.
 */
export function buildRunMetricsMatrix(
  validRunIds: readonly string[],
  points: readonly RawRunMetricPoint[],
  maxStepsPerSeries = 400,
): BatchRunMetricsMatrix {
  const allowedRuns = new Set(validRunIds);
  const metricKeySet = new Set<string>();
  const summaryMap: Record<string, Record<string, MutableSeriesSummary>> = {};
  const perSeries = new Map<string, RawRunMetricPoint[]>();

  for (const id of validRunIds) {
    summaryMap[id] = {};
  }

  for (const pt of points) {
    if (!allowedRuns.has(pt.runId) || !Number.isFinite(pt.value)) continue;

    metricKeySet.add(pt.key);

    const seriesKey = `${pt.runId}\u0000${pt.key}`;
    const bucket = perSeries.get(seriesKey);
    if (bucket) bucket.push(pt);
    else perSeries.set(seriesKey, [pt]);

    const runSummary = summaryMap[pt.runId];
    const existing = runSummary[pt.key];
    if (!existing) {
      runSummary[pt.key] = {
        min: pt.value,
        max: pt.value,
        lastValue: pt.value,
        lastStep: pt.step,
        count: 1,
      };
    } else {
      if (pt.value < existing.min) existing.min = pt.value;
      if (pt.value > existing.max) existing.max = pt.value;
      if (pt.step >= existing.lastStep) {
        existing.lastStep = pt.step;
        existing.lastValue = pt.value;
      }
      existing.count += 1;
    }
  }

  const stepMap = new Map<number, Record<string, Record<string, number>>>();
  for (const seriesPoints of perSeries.values()) {
    seriesPoints.sort((a, b) => a.step - b.step);
    const reduced =
      maxStepsPerSeries > 0 && seriesPoints.length > maxStepsPerSeries
        ? downsampleLttb(seriesPoints, maxStepsPerSeries)
        : seriesPoints;

    for (const pt of reduced) {
      let stepBucket = stepMap.get(pt.step);
      if (!stepBucket) {
        stepBucket = {};
        stepMap.set(pt.step, stepBucket);
      }
      let runCell = stepBucket[pt.runId];
      if (!runCell) {
        runCell = {};
        stepBucket[pt.runId] = runCell;
      }
      runCell[pt.key] = pt.value;
    }
  }

  const sortedSteps = Array.from(stepMap.keys()).sort((a, b) => a - b);
  const steps: MetricsMatrixStepRow[] = sortedSteps.map((step) => ({
    step,
    values: stepMap.get(step) ?? {},
  }));

  return {
    runIds: validRunIds.map(asRunId),
    metricKeys: Array.from(metricKeySet).sort(),
    steps,
    summaries: summaryMap,
  };
}

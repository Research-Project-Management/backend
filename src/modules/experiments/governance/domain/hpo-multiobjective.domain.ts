// ============================================================================
// Pure Domain: Multi-Objective HPO (ParEGO / Augmented Tchebycheff MOTPE)
// ============================================================================

import type {
  MetricDirection,
  RunSummary,
} from '../../core/types/experiments.type';

export interface SecondaryObjectiveSpec {
  readonly key: string;
  readonly direction: MetricDirection;
  readonly weight?: number;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function parseSecondaryObjectives(
  raw: unknown,
): readonly SecondaryObjectiveSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: SecondaryObjectiveSpec[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!isRecord(item)) continue;
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    if (!key || seen.has(key)) continue;
    const direction: MetricDirection =
      item.direction === 'minimize' ? 'minimize' : 'maximize';
    const weight =
      typeof item.weight === 'number' &&
      Number.isFinite(item.weight) &&
      item.weight > 0
        ? item.weight
        : undefined;
    seen.add(key);
    out.push({ key, direction, ...(weight !== undefined ? { weight } : {}) });
  }

  return out;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Samples a deterministic simplex weight vector per trial (Knowles 2006 ParEGO),
 * biased toward user-provided weights when specified, so successive TPE `ask`
 * queries explore the entire non-dominated Pareto front.
 */
function sampleSimplexWeights(
  specs: ReadonlyArray<{ weight?: number }>,
  trialIndex: number,
): readonly number[] {
  const k = specs.length;
  if (k === 1) return [1];
  const hasExplicit = specs.some((s) => typeof s.weight === 'number');
  if (hasExplicit && trialIndex % 2 === 0) {
    const raw = specs.map((s) => s.weight ?? 1);
    const sum = raw.reduce((a, b) => a + b, 0) || 1;
    return raw.map((w) => w / sum);
  }

  const rng = mulberry32(0x9e3779b9 ^ Math.imul(trialIndex + 1, 2654435761));
  const draws = specs.map((s) => {
    const u = Math.max(1e-6, rng());
    const expDraw = -Math.log(u);
    return expDraw * (s.weight ?? 1);
  });
  const total = draws.reduce((a, b) => a + b, 0) || 1;
  return draws.map((d) => d / total);
}

export const MOTPE_SYNTHETIC_KEY = '__motpe_regret__';

/**
 * Projects multi-objective completed trials onto a normalized Augmented
 * Tchebycheff regret scalar s(y) = max_j (w_j * r_j) + rho * sum_j (w_j * r_j)
 * where r_j in [0, 1] is 0 at the ideal point and 1 at the nadir point.
 * Lower regret is strictly better (`minimize`).
 */
export function scalarizeMultiObjectiveRuns(params: {
  completedRuns: readonly RunSummary[];
  primaryKey: string;
  primaryDirection: MetricDirection;
  secondaryObjectives: readonly SecondaryObjectiveSpec[];
  trialIndex: number;
}): {
  readonly runs: readonly RunSummary[];
  readonly objectiveKey: string;
  readonly direction: MetricDirection;
} {
  if (params.secondaryObjectives.length === 0) {
    return {
      runs: params.completedRuns,
      objectiveKey: params.primaryKey,
      direction: params.primaryDirection,
    };
  }

  const allObjectives: SecondaryObjectiveSpec[] = [
    { key: params.primaryKey, direction: params.primaryDirection, weight: 1 },
    ...params.secondaryObjectives.filter((o) => o.key !== params.primaryKey),
  ];

  const eligible = params.completedRuns.filter((run) =>
    allObjectives.every((obj) => {
      const v = run.summaryMetrics[obj.key];
      return typeof v === 'number' && Number.isFinite(v);
    }),
  );

  if (eligible.length < 2) {
    return {
      runs: params.completedRuns,
      objectiveKey: params.primaryKey,
      direction: params.primaryDirection,
    };
  }

  const bounds = allObjectives.map((obj) => {
    const vals = eligible.map((r) => r.summaryMetrics[obj.key]);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    return { ...obj, minV, maxV };
  });

  const weights = sampleSimplexWeights(allObjectives, params.trialIndex);
  const rho = 0.05;

  const projected: RunSummary[] = eligible.map((run) => {
    let maxWeighted = 0;
    let sumWeighted = 0;
    for (let j = 0; j < bounds.length; j += 1) {
      const b = bounds[j];
      const val = run.summaryMetrics[b.key];
      const span = b.maxV - b.minV;
      const regret =
        span <= 1e-12
          ? 0
          : b.direction === 'minimize'
            ? (val - b.minV) / span
            : (b.maxV - val) / span;
      const term = weights[j] * regret;
      if (term > maxWeighted) maxWeighted = term;
      sumWeighted += term;
    }
    const tchebycheff = Number((maxWeighted + rho * sumWeighted).toFixed(6));
    return {
      ...run,
      summaryMetrics: {
        ...run.summaryMetrics,
        [MOTPE_SYNTHETIC_KEY]: tchebycheff,
      },
    };
  });

  return {
    runs: projected,
    objectiveKey: MOTPE_SYNTHETIC_KEY,
    direction: 'minimize',
  };
}

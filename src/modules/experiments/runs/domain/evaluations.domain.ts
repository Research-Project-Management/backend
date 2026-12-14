// ============================================================================
// Pure Domain: Multimodal Step Media, Confusion Matrix, PR/ROC/Calibration,
// Weight/Gradient Histograms & Qualitative Evaluation Sample Slice Diffing
// ============================================================================

import {
  EVALUATION_KINDS,
  type EvaluationKind,
} from '../../core/types/experiments.type';

export { EVALUATION_KINDS, type EvaluationKind };

export interface ConfusionMatrixPayload {
  readonly labels: readonly string[];
  readonly matrix: ReadonlyArray<readonly number[]>;
  readonly normalized?: boolean;
}

export interface ConfusionMatrixSummary {
  readonly labels: readonly string[];
  readonly matrix: ReadonlyArray<readonly number[]>;
  readonly accuracy: number;
  readonly macroF1: number;
  readonly perClass: ReadonlyArray<{
    readonly label: string;
    readonly precision: number;
    readonly recall: number;
    readonly f1: number;
    readonly support: number;
  }>;
}

export function summarizeConfusionMatrix(
  payload: ConfusionMatrixPayload,
): ConfusionMatrixSummary {
  const k = payload.labels.length;
  let total = 0;
  let correct = 0;
  const rowSums = new Array<number>(k).fill(0);
  const colSums = new Array<number>(k).fill(0);

  for (let r = 0; r < k; r++) {
    const row = payload.matrix[r] ?? [];
    for (let c = 0; c < k; c++) {
      const num = Number(row[c] ?? 0);
      const val = Number.isFinite(num) ? Math.max(0, num) : 0;
      rowSums[r] += val;
      colSums[c] += val;
      total += val;
      if (r === c) correct += val;
    }
  }

  let f1Sum = 0;
  const perClass = payload.labels.map((label, idx) => {
    const rawTp = Number(payload.matrix[idx]?.[idx] ?? 0);
    const tp = Number.isFinite(rawTp) ? Math.max(0, rawTp) : 0;
    const precision = colSums[idx] > 0 ? tp / colSums[idx] : 0;
    const recall = rowSums[idx] > 0 ? tp / rowSums[idx] : 0;
    const f1 =
      precision + recall > 0
        ? (2 * precision * recall) / (precision + recall)
        : 0;
    f1Sum += f1;
    return {
      label,
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      f1: Number(f1.toFixed(4)),
      support: rowSums[idx],
    };
  });

  return {
    labels: payload.labels,
    matrix: payload.matrix,
    accuracy: total > 0 ? Number((correct / total).toFixed(4)) : 0,
    macroF1: k > 0 ? Number((f1Sum / k).toFixed(4)) : 0,
    perClass,
  };
}

export interface DiagnosticCurvePoint {
  readonly x: number;
  readonly y: number;
  readonly threshold?: number;
  readonly count?: number;
}

export interface DiagnosticCurvePayload {
  readonly points: readonly DiagnosticCurvePoint[];
  readonly auc?: number;
  readonly ece?: number;
}

export function computeTrapezoidalAuc(
  points: readonly DiagnosticCurvePoint[],
): number {
  if (points.length < 2) return 0;
  const sorted = [...points]
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .sort((a, b) => a.x - b.x);
  if (sorted.length < 2) return 0;

  let area = 0;
  for (let i = 1; i < sorted.length; i++) {
    const dx = sorted[i].x - sorted[i - 1].x;
    const avgY = (sorted[i].y + sorted[i - 1].y) / 2;
    area += dx * avgY;
  }
  return Number(Math.max(0, Math.min(1, area)).toFixed(4));
}

export function computeCalibrationEce(
  points: readonly DiagnosticCurvePoint[],
): number {
  const valid = points.filter(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
  );
  if (valid.length === 0) return 0;
  const totalWeight = valid.reduce((sum, p) => sum + (p.count ?? 1), 0);
  if (totalWeight <= 0) return 0;
  const weightedGap = valid.reduce(
    (sum, p) => sum + Math.abs(p.y - p.x) * (p.count ?? 1),
    0,
  );
  return Number((weightedGap / totalWeight).toFixed(4));
}

export interface HistogramPayload {
  readonly binEdges: readonly number[];
  readonly counts: readonly number[];
  readonly mean?: number;
  readonly std?: number;
  readonly min?: number;
  readonly max?: number;
}

export type GradientHealthStatus = 'healthy' | 'vanishing' | 'exploding';

export function diagnoseHistogramHealth(
  hist: HistogramPayload,
): GradientHealthStatus {
  const maxAbs = Math.max(
    Math.abs(hist.min ?? hist.binEdges[0] ?? 0),
    Math.abs(hist.max ?? hist.binEdges[hist.binEdges.length - 1] ?? 0),
  );
  if (maxAbs > 1e3 || !Number.isFinite(maxAbs)) return 'exploding';
  if (typeof hist.std === 'number' && hist.std < 1e-7 && maxAbs < 1e-6) {
    return 'vanishing';
  }
  return 'healthy';
}

export interface MediaStepItem {
  readonly artifactId?: string;
  readonly url?: string;
  readonly dataUri?: string;
  readonly mimeType: string;
  readonly caption?: string;
  readonly target?: string;
  readonly predicted?: string;
  readonly score?: number;
}

export interface EvalSampleRow {
  readonly sampleId: string;
  readonly input: string;
  readonly target: string;
  readonly prediction: string;
  readonly score?: number;
  readonly loss?: number;
  readonly correct?: boolean;
  readonly slice?: string;
}

export type SampleDiffCategory =
  'improvement' | 'regression' | 'both_correct' | 'persistent_error';

export interface SampleDiffEntry {
  readonly sampleId: string;
  readonly slice: string;
  readonly input: string;
  readonly target: string;
  readonly baselinePrediction: string;
  readonly candidatePrediction: string;
  readonly baselineCorrect: boolean;
  readonly candidateCorrect: boolean;
  readonly lossDelta: number | null;
  readonly category: SampleDiffCategory;
}

export interface EvaluationSampleDiffResult {
  readonly totalMatched: number;
  readonly improvements: number;
  readonly regressions: number;
  readonly persistentErrors: number;
  readonly bothCorrect: number;
  readonly sliceBreakdown: ReadonlyArray<{
    readonly slice: string;
    readonly count: number;
    readonly baselineAccuracy: number;
    readonly candidateAccuracy: number;
    readonly deltaAccuracy: number;
  }>;
  readonly entries: readonly SampleDiffEntry[];
}

function isRowCorrect(row: EvalSampleRow): boolean {
  if (typeof row.correct === 'boolean') return row.correct;
  return row.prediction.trim() === row.target.trim();
}

export function diffEvaluationSamples(params: {
  readonly baselineRows: readonly EvalSampleRow[];
  readonly candidateRows: readonly EvalSampleRow[];
  readonly sliceFilter?: string;
}): EvaluationSampleDiffResult {
  const cleanSlice = params.sliceFilter?.trim().toLowerCase();
  const baseById = new Map<string, EvalSampleRow>();
  for (const r of params.baselineRows) {
    baseById.set(r.sampleId, r);
  }

  const entries: SampleDiffEntry[] = [];
  let improvements = 0;
  let regressions = 0;
  let persistentErrors = 0;
  let bothCorrect = 0;

  const sliceAgg = new Map<
    string,
    { count: number; baseOk: number; candOk: number }
  >();

  for (const cand of params.candidateRows) {
    const base = baseById.get(cand.sampleId);
    if (!base) continue;
    const slice = (cand.slice ?? base.slice ?? 'default').trim() || 'default';
    if (cleanSlice && slice.toLowerCase() !== cleanSlice) continue;

    const baseOk = isRowCorrect(base);
    const candOk = isRowCorrect(cand);
    let category: SampleDiffCategory = 'both_correct';

    if (!baseOk && candOk) {
      category = 'improvement';
      improvements += 1;
    } else if (baseOk && !candOk) {
      category = 'regression';
      regressions += 1;
    } else if (!baseOk && !candOk) {
      category = 'persistent_error';
      persistentErrors += 1;
    } else {
      bothCorrect += 1;
    }

    const lossDelta =
      typeof cand.loss === 'number' && typeof base.loss === 'number'
        ? Number((cand.loss - base.loss).toFixed(4))
        : null;

    entries.push({
      sampleId: cand.sampleId,
      slice,
      input: cand.input,
      target: cand.target,
      baselinePrediction: base.prediction,
      candidatePrediction: cand.prediction,
      baselineCorrect: baseOk,
      candidateCorrect: candOk,
      lossDelta,
      category,
    });

    const cur = sliceAgg.get(slice) ?? { count: 0, baseOk: 0, candOk: 0 };
    cur.count += 1;
    if (baseOk) cur.baseOk += 1;
    if (candOk) cur.candOk += 1;
    sliceAgg.set(slice, cur);
  }

  const sliceBreakdown = Array.from(sliceAgg.entries())
    .map(([slice, agg]) => {
      const baseAcc = agg.count > 0 ? agg.baseOk / agg.count : 0;
      const candAcc = agg.count > 0 ? agg.candOk / agg.count : 0;
      return {
        slice,
        count: agg.count,
        baselineAccuracy: Number(baseAcc.toFixed(4)),
        candidateAccuracy: Number(candAcc.toFixed(4)),
        deltaAccuracy: Number((candAcc - baseAcc).toFixed(4)),
      };
    })
    .sort((a, b) => a.deltaAccuracy - b.deltaAccuracy);

  const priorityOrder: Record<SampleDiffCategory, number> = {
    regression: 0,
    improvement: 1,
    persistent_error: 2,
    both_correct: 3,
  };

  entries.sort(
    (a, b) =>
      priorityOrder[a.category] - priorityOrder[b.category] ||
      a.sampleId.localeCompare(b.sampleId),
  );

  return {
    totalMatched: entries.length,
    improvements,
    regressions,
    persistentErrors,
    bothCorrect,
    sliceBreakdown,
    entries,
  };
}

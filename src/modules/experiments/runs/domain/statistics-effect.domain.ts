// ============================================================================
// Pure Domain: Welford Online Stats, Effect Size (Hedges' g) & Holm-Bonferroni
// ============================================================================

export interface WelfordMetricStats {
  readonly mean: number;
  readonly std: number;
  readonly n: number;
  readonly min: number;
  readonly max: number;
}

export class WelfordOnlineStats {
  private count = 0;
  private meanVal = 0;
  private m2 = 0;
  private minVal = Number.POSITIVE_INFINITY;
  private maxVal = Number.NEGATIVE_INFINITY;

  push(x: number): void {
    this.count += 1;
    const delta = x - this.meanVal;
    this.meanVal += delta / this.count;
    const delta2 = x - this.meanVal;
    this.m2 += delta * delta2;
    if (x < this.minVal) this.minVal = x;
    if (x > this.maxVal) this.maxVal = x;
  }

  finalize(): WelfordMetricStats | null {
    if (this.count === 0) return null;
    const sampleVariance = this.count > 1 ? this.m2 / (this.count - 1) : 0;
    return {
      mean: Number(this.meanVal.toFixed(6)),
      std: Number(Math.sqrt(Math.max(0, sampleVariance)).toFixed(6)),
      n: this.count,
      min: Number(this.minVal.toFixed(6)),
      max: Number(this.maxVal.toFixed(6)),
    };
  }
}

/**
 * Computes sample mean and unbiased sample variance (n - 1 denominator).
 */
function sampleMeanVar(values: readonly number[]): {
  mean: number;
  variance: number;
  n: number;
} {
  const n = values.length;
  if (n === 0) return { mean: 0, variance: 0, n: 0 };
  let mean = 0;
  let m2 = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = values[i] - mean;
    mean += delta / (i + 1);
    m2 += delta * (values[i] - mean);
  }
  return {
    mean,
    variance: n > 1 ? m2 / (n - 1) : 0,
    n,
  };
}

/**
 * Computes Hedges' g (1981): Cohen's d multiplied by exact small-sample
 * unbiased correction factor J(df) = 1 - 3 / (4 * df - 1), where df = n1 + n2 - 2.
 * Recommended for empirical ML benchmarks with 3 <= n <= 10 seeds.
 */
export function computeHedgesG(
  candidateValues: readonly number[],
  baselineValues: readonly number[],
): number | null {
  const c = sampleMeanVar(candidateValues);
  const b = sampleMeanVar(baselineValues);
  const df = c.n + b.n - 2;
  if (c.n < 2 || b.n < 2 || df < 2) return null;

  const pooledVar = ((c.n - 1) * c.variance + (b.n - 1) * b.variance) / df;
  if (pooledVar <= 1e-18) {
    if (Math.abs(c.mean - b.mean) <= 1e-12) return 0;
    return null;
  }

  const cohensD = (c.mean - b.mean) / Math.sqrt(pooledVar);
  const jCorrection = 1 - 3 / (4 * df - 1);
  return Number((jCorrection * cohensD).toFixed(4));
}

/**
 * Holm-Bonferroni (1979) step-down multiple hypothesis testing correction.
 * Controls Family-Wise Error Rate (FWER) uniformly with strictly higher power
 * than classical Bonferroni when comparing m >= 2 candidate models to a baseline.
 */
export function applyHolmBonferroni(
  rawPValues: Readonly<Record<string, number | null>>,
): Readonly<Record<string, number | null>> {
  const validEntries: Array<{ key: string; p: number }> = [];
  const out: Record<string, number | null> = {};

  for (const [key, val] of Object.entries(rawPValues)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      validEntries.push({ key, p: Math.min(1, Math.max(0, val)) });
    } else {
      out[key] = null;
    }
  }

  const m = validEntries.length;
  if (m === 0) return out;

  validEntries.sort((a, b) => a.p - b.p || a.key.localeCompare(b.key));

  let runningMax = 0;
  for (let i = 0; i < m; i += 1) {
    const multiplier = m - i;
    const rawAdj = validEntries[i].p * multiplier;
    runningMax = Math.min(1, Math.max(runningMax, rawAdj));
    out[validEntries[i].key] = Number(runningMax.toFixed(6));
  }

  return out;
}

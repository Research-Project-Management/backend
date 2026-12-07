// ============================================================================
// Pure Domain: Schuirmann's Two One-Sided Tests (TOST Equivalence Testing) &
// A-Priori Statistical Power / Minimum Seeds Estimator
// References:
// - Schuirmann (1987), A comparison of the Two One-Sided Tests Procedure and the Power Approach
// - Lakens (2017), Equivalence Tests: A Practical Primer for t Tests, Correlations, and Meta-Analyses
// ============================================================================

import { mean, sampleVariance } from 'simple-statistics';
import {
  computeWelchTTest,
  regularizedIncompleteBeta,
} from './statistics.domain';

/**
 * Standard normal CDF Phi(z) via Abramowitz & Stegun 7.1.26 (error < 1.5e-7).
 */
function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
    t;
  const erf = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/**
 * Inverse standard normal quantile Phi^{-1}(p) via Peter Acklam's rational approximation.
 */
function normalQuantile(p: number): number {
  const clamped = Math.min(1 - 1e-12, Math.max(1e-12, p));
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (clamped < pLow) {
    const q = Math.sqrt(-2 * Math.log(clamped));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) *
        q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return (
    -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

/**
 * Exact Student-t CDF F_{T_df}(t) via regularized incomplete beta function I_x(df/2, 1/2).
 */
function studentTCdf(t: number, df: number): number {
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
  const x = df / (df + t * t);
  const twoSidedTail = regularizedIncompleteBeta(x, df / 2, 0.5);
  return t >= 0 ? 1 - 0.5 * twoSidedTail : 0.5 * twoSidedTail;
}

function studentTQuantile(p: number, df: number): number {
  const z = normalQuantile(p);
  if (df > 200) return z;
  const g1 = (z * z * z + z) / 4;
  const g2 = (5 * Math.pow(z, 5) + 16 * z * z * z + 3 * z) / 96;
  return z + g1 / df + g2 / (df * df);
}

export interface TostEquivalenceResult {
  readonly pTost: number;
  readonly pLower: number;
  readonly pUpper: number;
  readonly meanDiff: number;
  readonly marginAbs: number;
  readonly ci90Low: number;
  readonly ci90High: number;
  readonly isEquivalent: boolean;
}

/**
 * Performs Schuirmann's Two One-Sided Tests (TOST) for practical equivalence
 * within [-marginAbs, +marginAbs]. Essential for ablation / model-compression studies
 * where failing to reject Welch's H0 (p > 0.05) does NOT prove equivalence.
 */
export function computeTostEquivalence(params: {
  readonly candidateValues: readonly number[];
  readonly baselineValues: readonly number[];
  readonly marginAbs?: number;
  readonly relativeMarginPct?: number;
  readonly alpha?: number;
}): TostEquivalenceResult | null {
  const cand = params.candidateValues.filter(Number.isFinite);
  const base = params.baselineValues.filter(Number.isFinite);
  if (cand.length < 3 || base.length < 3) return null;

  const meanC = mean(cand);
  const meanB = mean(base);
  const varC = sampleVariance(cand);
  const varB = sampleVariance(base);
  const meanDiff = meanC - meanB;

  const marginAbs =
    typeof params.marginAbs === 'number' && params.marginAbs > 0
      ? params.marginAbs
      : Math.max(1e-4, Math.abs(meanB) * (params.relativeMarginPct ?? 0.02));

  const seSq = varC / cand.length + varB / base.length;
  if (seSq <= 1e-18) {
    const inside = Math.abs(meanDiff) < marginAbs;
    return {
      pTost: inside ? 0 : 1,
      pLower: meanDiff > -marginAbs ? 0 : 1,
      pUpper: meanDiff < marginAbs ? 0 : 1,
      meanDiff: Number(meanDiff.toFixed(6)),
      marginAbs: Number(marginAbs.toFixed(6)),
      ci90Low: Number(meanDiff.toFixed(6)),
      ci90High: Number(meanDiff.toFixed(6)),
      isEquivalent: inside,
    };
  }

  const se = Math.sqrt(seSq);
  const welch = computeWelchTTest(cand, base);
  const df = Math.max(
    2,
    welch?.degreesOfFreedom ?? cand.length + base.length - 2,
  );

  // H0_lower: meanDiff <= -marginAbs  -> reject when tLower >> 0
  const tLower = (meanDiff + marginAbs) / se;
  const pLower = Math.max(0, Math.min(1, 1 - studentTCdf(tLower, df)));

  // H0_upper: meanDiff >= +marginAbs  -> reject when tUpper << 0
  const tUpper = (meanDiff - marginAbs) / se;
  const pUpper = Math.max(0, Math.min(1, studentTCdf(tUpper, df)));

  const pTost = Math.max(pLower, pUpper);
  const alpha = params.alpha ?? 0.05;
  const tCrit90 = studentTQuantile(1 - alpha, df);
  const ci90Low = meanDiff - tCrit90 * se;
  const ci90High = meanDiff + tCrit90 * se;

  return {
    pTost: Number(pTost.toFixed(6)),
    pLower: Number(pLower.toFixed(6)),
    pUpper: Number(pUpper.toFixed(6)),
    meanDiff: Number(meanDiff.toFixed(6)),
    marginAbs: Number(marginAbs.toFixed(6)),
    ci90Low: Number(ci90Low.toFixed(6)),
    ci90High: Number(ci90High.toFixed(6)),
    isEquivalent: pTost < alpha,
  };
}

export interface PowerAnalysisEstimate {
  readonly recommendedSeedsPerGroup: number;
  readonly achievedPower: number;
  readonly effectSizeD: number;
  readonly alpha: number;
  readonly targetPower: number;
  readonly powerAtCurrentSeeds: number | null;
  readonly curve: ReadonlyArray<{
    readonly seeds: number;
    readonly power: number;
  }>;
}

function twoSamplePowerAtN(n: number, d: number, alpha: number): number {
  const absD = Math.abs(d);
  if (absD <= 1e-9) return alpha;
  const df = Math.max(2, 2 * n - 2);
  const tCrit = studentTQuantile(1 - alpha / 2, df);
  const noncentrality = absD * Math.sqrt(n / 2);
  const power =
    1 - normalCdf(tCrit - noncentrality) + normalCdf(-tCrit - noncentrality);
  return Math.max(0, Math.min(1, power));
}

/**
 * Estimates the minimum number of random seeds per configuration needed to
 * achieve target statistical power (default 1 - beta = 0.80 at alpha = 0.05).
 */
export function estimateRequiredSeedsPower(params: {
  readonly effectSizeD?: number;
  readonly minDetectableDelta?: number;
  readonly observedStd?: number;
  readonly currentSeeds?: number;
  readonly alpha?: number;
  readonly targetPower?: number;
}): PowerAnalysisEstimate {
  const alpha = Math.min(0.2, Math.max(1e-4, params.alpha ?? 0.05));
  const targetPower = Math.min(0.99, Math.max(0.5, params.targetPower ?? 0.8));

  let d = params.effectSizeD ?? 0.8;
  if (
    typeof params.minDetectableDelta === 'number' &&
    typeof params.observedStd === 'number' &&
    params.observedStd > 1e-12
  ) {
    d = Math.abs(params.minDetectableDelta) / params.observedStd;
  }
  const cleanD = Math.max(0.15, Math.abs(d));

  let recommended = 100;
  let achieved = twoSamplePowerAtN(100, cleanD, alpha);
  for (let n = 3; n <= 100; n += 1) {
    const pwr = twoSamplePowerAtN(n, cleanD, alpha);
    if (pwr >= targetPower) {
      recommended = n;
      achieved = pwr;
      break;
    }
  }

  const checkpoints = [3, 5, 8, 10, 15, 20, 30, 50];
  const curve = checkpoints.map((seeds) => ({
    seeds,
    power: Number(twoSamplePowerAtN(seeds, cleanD, alpha).toFixed(4)),
  }));

  const powerAtCurrentSeeds =
    typeof params.currentSeeds === 'number' && params.currentSeeds >= 2
      ? Number(twoSamplePowerAtN(params.currentSeeds, cleanD, alpha).toFixed(4))
      : null;

  return {
    recommendedSeedsPerGroup: recommended,
    achievedPower: Number(achieved.toFixed(4)),
    effectSizeD: Number(cleanD.toFixed(4)),
    alpha,
    targetPower,
    powerAtCurrentSeeds,
    curve,
  };
}

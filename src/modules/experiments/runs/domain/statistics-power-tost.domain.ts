// ============================================================================
// Pure Domain: Schuirmann's Two One-Sided Tests (TOST Equivalence Testing) &
// A-Priori Statistical Power / Minimum Seeds Estimator
// References:
// - Schuirmann (1987), A comparison of the Two One-Sided Tests Procedure and the Power Approach
// - Lakens (2017), Equivalence Tests: A Practical Primer for t Tests, Correlations, and Meta-Analyses
// ============================================================================

import tQuantile from '@stdlib/stats-base-dists-t-quantile';
import {
  cumulativeStdNormalProbability,
  mean,
  probit,
  sampleVariance,
} from 'simple-statistics';
import {
  computeWelchTTest,
  regularizedIncompleteBeta,
} from './statistics.domain';

/**
 * Standard normal CDF Phi(z) via simple-statistics with non-finite boundary guard.
 */
function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  return cumulativeStdNormalProbability(z);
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
  const clamped = Math.min(1 - 1e-12, Math.max(1e-12, p));
  if (!Number.isFinite(df) || df > 1e6) return probit(clamped);
  return tQuantile(clamped, Math.max(1, df));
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

  const rawMarginPct = params.relativeMarginPct ?? 0.02;
  const marginFraction = rawMarginPct > 1 ? rawMarginPct / 100 : rawMarginPct;
  const marginAbs =
    typeof params.marginAbs === 'number' && params.marginAbs > 0
      ? params.marginAbs
      : Math.max(1e-4, Math.abs(meanB) * marginFraction);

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

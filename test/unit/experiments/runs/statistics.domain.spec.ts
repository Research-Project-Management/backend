import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import {
  compareRuns,
  computeExperimentComparisonMatrix,
  computeParetoFrontier,
} from '@/modules/experiments/runs/domain/analytics.domain';
import { resolveMetricDirection } from '@/modules/experiments/runs/domain/metric-direction.domain';
import {
  applyHolmBonferroni,
  computeHedgesG,
  WelfordOnlineStats,
} from '@/modules/experiments/runs/domain/statistics-effect.domain';
import {
  computeTostEquivalence,
  estimateRequiredSeedsPower,
} from '@/modules/experiments/runs/domain/statistics-power-tost.domain';
import { computeRliableMultiBenchmarkReport } from '@/modules/experiments/runs/domain/statistics-rliable.domain';
import {
  buildGroupStatisticalTests,
  compareSeedDistributions,
  computeBootstrapDeltaCi,
  computeInterquartileMean,
  computeWelchTTest,
} from '@/modules/experiments/runs/domain/statistics.domain';

describe('Experiment Statistical Comparison, Effect Sizes & Equivalence', () => {
  const runs: RunSummary[] = [
    {
      id: asRunId('run-1'),
      experimentId: asExperimentId('exp-1'),
      name: 'baseline_phobert',
      status: 'completed',
      isBaseline: true,
      isSota: false,
      hyperparameters: { lr: 0.0001, batchSize: 16 },
      summaryMetrics: { f1: 0.82, loss: 0.45 },
    },
    {
      id: asRunId('run-2'),
      experimentId: asExperimentId('exp-1'),
      name: 'proposed_lora',
      status: 'completed',
      isBaseline: false,
      isSota: true,
      hyperparameters: { lr: 0.0002, batchSize: 16 },
      summaryMetrics: { f1: 0.89, loss: 0.31 },
    },
  ];

  it('resolves metric direction accurately with defaults and explicit overrides', () => {
    for (const minKey of [
      'loss',
      'val_loss',
      'train_loss',
      'perplexity',
      'ppl',
      'wer',
      'cer',
      'mae',
      'rmse',
      'mse',
      'latency',
      'time',
      'memory',
    ]) {
      expect(resolveMetricDirection(minKey)).toBe('minimize');
    }
    expect(resolveMetricDirection('f1')).toBe('maximize');
    expect(resolveMetricDirection('accuracy')).toBe('maximize');
    expect(
      resolveMetricDirection('custom_score', { custom_score: 'minimize' }),
    ).toBe('minimize');
  });

  it('computes compareRuns deltas, minimize/maximize ranking, best/secondBest, and Welford stats', () => {
    const threeRuns: RunSummary[] = [
      ...runs,
      {
        id: asRunId('run-3'),
        experimentId: asExperimentId('exp-1'),
        name: 'ablation_dropout_lr',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 0.0003, batchSize: 32 },
        summaryMetrics: { f1: 0.86, loss: 0.36 },
      },
    ];

    const res = computeExperimentComparisonMatrix(threeRuns);
    expect(res.baselineRunId).toBe('run-1');
    expect(res.bestRunIds).toEqual({ f1: 'run-2', loss: 'run-2' });
    expect(res.secondBestRunIds).toEqual({ f1: 'run-3', loss: 'run-3' });

    const r1 = res.rows[0];
    const r2 = res.rows[1];
    const r3 = res.rows[2];

    expect(r2.deltas.f1).toBeCloseTo(0.07, 5);
    expect(r2.cells.f1).toMatchObject({
      value: 0.89,
      rank: 1,
      isBest: true,
      isSecondBest: false,
    });
    expect(r2.cells.f1.deltaPct).toBeCloseTo((0.07 / 0.82) * 100, 2);

    expect(r3.cells.f1).toMatchObject({
      value: 0.86,
      rank: 2,
      isBest: false,
      isSecondBest: true,
    });
    expect(r3.cells.loss).toMatchObject({
      value: 0.36,
      rank: 2,
      isBest: false,
      isSecondBest: true,
    });
    expect(r1.cells.loss).toMatchObject({
      value: 0.45,
      rank: 3,
      isBest: false,
      isSecondBest: false,
    });

    // Welford online mean/std for f1 = [0.82, 0.89, 0.86] -> mean = 0.856667
    expect(res.metricColumns.f1.stats?.n).toBe(3);
    expect(res.metricColumns.f1.stats?.mean).toBeCloseTo(0.856667, 5);
    expect(res.metricColumns.f1.stats?.std).toBeCloseTo(0.035119, 5);

    expect(res.paramDiffs.find((p) => p.key === 'lr')?.differs).toBe(true);
    expect(res.paramDiffs.find((p) => p.key === 'batchSize')?.differs).toBe(
      true,
    );
  });

  it('detects single-factor ablation vs multi-factor changes and baseline', () => {
    const ablationRuns: RunSummary[] = [
      {
        id: asRunId('base'),
        experimentId: asExperimentId('exp-abl'),
        name: 'full_model',
        status: 'completed',
        isBaseline: true,
        isSota: false,
        hyperparameters: { lr: 1e-4, dropout: 0.1, warmup: 500, seed: 42 },
        summaryMetrics: { f1: 0.9 },
      },
      {
        id: asRunId('no-dropout'),
        experimentId: asExperimentId('exp-abl'),
        name: 'wo_dropout',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 1e-4, dropout: 0.0, warmup: 500, seed: 43 },
        summaryMetrics: { f1: 0.87 },
      },
      {
        id: asRunId('multi-change'),
        experimentId: asExperimentId('exp-abl'),
        name: 'lr_and_warmup',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 5e-4, dropout: 0.1, warmup: 0, seed: 42 },
        summaryMetrics: { f1: 0.84 },
      },
    ];

    const res = compareRuns(ablationRuns);
    expect(res.rows[0].ablationFactor).toBe('baseline');
    expect(res.rows[0].changedParams).toEqual([]);

    expect(res.rows[1].changedParams).toEqual(['dropout']);
    expect(res.rows[1].ablationFactor).toBe('dropout');

    expect(res.rows[2].changedParams).toEqual(['lr', 'warmup']);
    expect(res.rows[2].ablationFactor).toBe('multi_factor');
  });

  it('groups multi-seed runs ignoring seed/random_seed/trial_id with Welford mean ± std', () => {
    const seededRuns: RunSummary[] = [
      {
        id: asRunId('s1'),
        experimentId: asExperimentId('exp-seed'),
        name: 'lora_s1',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 2e-4, rank: 8, seed: 1, trial_id: 't-1' },
        summaryMetrics: { f1: 0.88, wer: 0.12 },
      },
      {
        id: asRunId('s2'),
        experimentId: asExperimentId('exp-seed'),
        name: 'lora_s2',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: {
          lr: 2e-4,
          rank: 8,
          seed: 2,
          random_seed: 2,
          trial_id: 't-2',
        },
        summaryMetrics: { f1: 0.9, wer: 0.1 },
      },
      {
        id: asRunId('s3'),
        experimentId: asExperimentId('exp-seed'),
        name: 'lora_s3',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 2e-4, rank: 8, seed: 3, trial_id: 't-3' },
        summaryMetrics: { f1: 0.92, wer: 0.08 },
      },
      {
        id: asRunId('solo'),
        experimentId: asExperimentId('exp-seed'),
        name: 'baseline_single',
        status: 'completed',
        isBaseline: true,
        isSota: false,
        hyperparameters: { lr: 1e-4, rank: 4, seed: 1 },
        summaryMetrics: { f1: 0.81, wer: 0.19 },
      },
    ];

    const res = compareRuns(seededRuns);
    expect(res.seedGroups).toHaveLength(1);
    const group = res.seedGroups[0];
    expect(group.n).toBe(3);
    expect(group.runIds).toEqual(['s1', 's2', 's3']);
    expect(group.hyperparameters).toEqual({ lr: 2e-4, rank: 8 });
    expect(group.metrics.f1.mean).toBeCloseTo(0.9, 6);
    expect(group.metrics.f1.std).toBeCloseTo(0.02, 6);
    expect(group.metrics.f1.n).toBe(3);
    expect(group.metrics.wer.mean).toBeCloseTo(0.1, 6);
    expect(group.metrics.wer.std).toBeCloseTo(0.02, 6);
  });

  it('computes multi-objective Pareto frontier across accuracy (maximize) and latency (minimize)', () => {
    const frontierRuns: RunSummary[] = [
      {
        id: asRunId('fast-small'),
        experimentId: asExperimentId('exp-p'),
        name: 'distilbert',
        status: 'completed',
        isBaseline: true,
        isSota: false,
        hyperparameters: { model: 'distil' },
        summaryMetrics: { f1: 0.85, latency: 12 },
      },
      {
        id: asRunId('accurate-large'),
        experimentId: asExperimentId('exp-p'),
        name: 'deberta_large',
        status: 'completed',
        isBaseline: false,
        isSota: true,
        hyperparameters: { model: 'deberta' },
        summaryMetrics: { f1: 0.93, latency: 48 },
      },
      {
        id: asRunId('dominated-slow'),
        experimentId: asExperimentId('exp-p'),
        name: 'legacy_lstm',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { model: 'lstm' },
        summaryMetrics: { f1: 0.82, latency: 25 },
      },
    ];

    const paretoIds = computeParetoFrontier(frontierRuns, ['f1', 'latency']);
    expect(paretoIds).toEqual(['fast-small', 'accurate-large']);

    const matrix = compareRuns(frontierRuns, {
      objectiveKeys: ['f1', 'latency'],
    });
    expect(matrix.paretoOptimalRunIds).toEqual([
      'fast-small',
      'accurate-large',
    ]);
    expect(matrix.rows.map((r) => r.isParetoOptimal)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('excludes runs missing any Pareto objective instead of treating missing data as dominance', () => {
    const result = computeParetoFrontier(
      [
        {
          id: asRunId('complete'),
          experimentId: asExperimentId('exp-p-missing'),
          name: 'complete',
          status: 'completed',
          isBaseline: false,
          isSota: false,
          hyperparameters: {},
          summaryMetrics: { accuracy: 0.9, latency: 20 },
        },
        {
          id: asRunId('partial'),
          experimentId: asExperimentId('exp-p-missing'),
          name: 'partial',
          status: 'completed',
          isBaseline: false,
          isSota: false,
          hyperparameters: {},
          summaryMetrics: { accuracy: 0.8 },
        },
      ],
      ['accuracy', 'latency'],
    );

    expect(result).toEqual(['complete']);
  });

  it('computes exact Welch t-test p-values, Bootstrap 95% CIs, IQM, and enforces n>=3 Dror guardrail', () => {
    // Known equal samples -> t = 0, p = 1
    const eq = computeWelchTTest([0.85, 0.86, 0.84], [0.85, 0.86, 0.84]);
    expect(eq?.tStat).toBe(0);
    expect(eq?.pValue).toBeCloseTo(1, 6);

    // Clearly separated 5-seed distributions -> p < 1e-5
    const cand = [0.921, 0.925, 0.919, 0.923, 0.922];
    const base = [0.841, 0.838, 0.844, 0.84, 0.842];
    const welch = computeWelchTTest(cand, base);
    expect(welch).not.toBeNull();
    expect(welch!.tStat).toBeGreaterThan(45);
    expect(welch!.pValue).toBeLessThan(1e-6);

    const boot = computeBootstrapDeltaCi(cand, base, 2000, 42);
    expect(boot).not.toBeNull();
    expect(boot!.ci95Low).toBeGreaterThan(0.075);
    expect(boot!.ci95High).toBeLessThan(0.086);

    // IQM trims extreme outlier seeds
    expect(
      computeInterquartileMean([0.1, 0.9, 0.91, 0.92, 0.91, 0.9, 0.92, 0.99]),
    ).toBeCloseTo(0.91, 2);

    // Guardrail when n < 3
    const underpowered = compareSeedDistributions({
      metricKey: 'f1',
      direction: 'maximize',
      candidateValues: [0.95, 0.96],
      baselineValues: [0.8, 0.81],
    });
    expect(underpowered.significanceTier).toBe('insufficient_seeds');
    expect(underpowered.isSignificant).toBe(false);

    const rigorous = compareSeedDistributions({
      metricKey: 'f1',
      direction: 'maximize',
      candidateValues: cand,
      baselineValues: base,
    });
    expect(rigorous.isSignificant).toBe(true);
    expect(rigorous.significanceTier).toBe('p<0.01');
  });

  it('computes Welford online variance, small-sample Hedges g, and Holm-Bonferroni FWER adjustment', () => {
    const welford = new WelfordOnlineStats();
    for (const v of [0.8, 0.85, 0.9]) welford.push(v);
    const stats = welford.finalize();
    expect(stats).toEqual({
      mean: 0.85,
      std: 0.05,
      n: 3,
      min: 0.8,
      max: 0.9,
    });

    // Hedges' g applies exact small-sample bias correction J(df) = 1 - 3 / (4*df - 1)
    const cand = [0.92, 0.93, 0.94];
    const base = [0.8, 0.81, 0.82];
    // Pooled std = 0.01 -> Cohen's d = (0.93 - 0.81) / 0.01 = 12.0
    // df = 3 + 3 - 2 = 4 -> J(4) = 1 - 3/15 = 0.8 -> Hedges' g = 9.6
    expect(computeHedgesG(cand, base)).toBeCloseTo(9.6, 4);
    expect(computeHedgesG([0.9], [0.8])).toBeNull();

    // Holm-Bonferroni step-down monotone adjustment across m = 3 hypotheses
    const holm = applyHolmBonferroni({
      modelA: 0.004,
      modelB: 0.02,
      modelC: 0.04,
      underpowered: null,
    });
    // Sorted: modelA (0.004 * 3 = 0.012), modelB (max(0.012, 0.02 * 2) = 0.04), modelC (max(0.04, 0.04 * 1) = 0.04)
    expect(holm.modelA).toBeCloseTo(0.012, 6);
    expect(holm.modelB).toBeCloseTo(0.04, 6);
    expect(holm.modelC).toBeCloseTo(0.04, 6);
    expect(holm.underpowered).toBeNull();

    // Multi-group buildGroupStatisticalTests wires adjustedPValue & hedgesG cleanly
    const groupTests = buildGroupStatisticalTests({
      seedBuckets: [
        {
          groupKey: 'base',
          runIds: ['b1', 'b2', 'b3'],
          valuesByMetric: { f1: [0.8, 0.81, 0.82] },
        },
        {
          groupKey: 'cand-strong',
          runIds: ['c1', 'c2', 'c3'],
          valuesByMetric: { f1: [0.92, 0.93, 0.94] },
        },
        {
          groupKey: 'cand-marginal',
          runIds: ['m1', 'm2', 'm3'],
          valuesByMetric: { f1: [0.835, 0.845, 0.855] },
        },
      ],
      baselineRunId: 'b1',
      metricKeys: ['f1'],
      metricDirections: { f1: 'maximize' },
    });
    expect(groupTests['cand-strong']?.f1.hedgesG).toBeCloseTo(9.6, 3);
    expect(groupTests['cand-strong']?.f1.adjustedPValue).toBeDefined();
    expect(
      groupTests['cand-strong']?.f1.adjustedPValue ?? -1,
    ).toBeGreaterThanOrEqual(groupTests['cand-strong']?.f1.pValue ?? 0);
  });

  it('enforces n >= 3 guard and zero-variance boundary in TOST equivalence testing', () => {
    expect(
      computeTostEquivalence({
        candidateValues: [0.9, 0.91],
        baselineValues: [0.9, 0.9, 0.91],
      }),
    ).toBeNull();

    const insideZeroVar = computeTostEquivalence({
      candidateValues: [0.9, 0.9, 0.9],
      baselineValues: [0.895, 0.895, 0.895],
      relativeMarginPct: 0.02,
    });
    expect(insideZeroVar?.isEquivalent).toBe(true);

    const outsideZeroVar = computeTostEquivalence({
      candidateValues: [0.95, 0.95, 0.95],
      baselineValues: [0.85, 0.85, 0.85],
      relativeMarginPct: 0.02,
    });
    expect(outsideZeroVar?.isEquivalent).toBe(false);
  });

  it('normalizes percentage relativeMarginPct (> 1) identically to decimal fractions in TOST', () => {
    const asPercent = computeTostEquivalence({
      candidateValues: [0.801, 0.802, 0.799, 0.8],
      baselineValues: [0.8, 0.801, 0.799, 0.8],
      relativeMarginPct: 2,
    });
    const asFraction = computeTostEquivalence({
      candidateValues: [0.801, 0.802, 0.799, 0.8],
      baselineValues: [0.8, 0.801, 0.799, 0.8],
      relativeMarginPct: 0.02,
    });

    expect(asPercent).not.toBeNull();
    expect(asPercent?.marginAbs).toBeCloseTo(asFraction?.marginAbs ?? 0, 8);
    expect(asPercent?.isEquivalent).toBe(asFraction?.isEquivalent);
  });

  it('computes TOST, Power, and rliable IQM across multi-benchmark results', () => {
    const tostEq = computeTostEquivalence({
      baselineValues: [0.901, 0.9, 0.899, 0.902, 0.898],
      candidateValues: [0.9015, 0.9005, 0.8995, 0.901, 0.899],
      relativeMarginPct: 0.02,
    });
    expect(tostEq?.isEquivalent).toBe(true);
    expect(tostEq?.pTost).toBeLessThan(0.05);

    const power = estimateRequiredSeedsPower({
      effectSizeD: 1.2,
      targetPower: 0.8,
    });
    expect(power.recommendedSeedsPerGroup).toBeGreaterThanOrEqual(3);
    expect(power.achievedPower).toBeGreaterThanOrEqual(0.8);

    const rliable = computeRliableMultiBenchmarkReport({
      records: [
        {
          runId: '1',
          methodName: 'Baseline',
          benchmarkName: 'CIFAR10',
          score: 0.9,
          isBaseline: true,
        },
        {
          runId: '2',
          methodName: 'Baseline',
          benchmarkName: 'CIFAR100',
          score: 0.7,
          isBaseline: true,
        },
        {
          runId: '3',
          methodName: 'Proposed',
          benchmarkName: 'CIFAR10',
          score: 0.94,
        },
        {
          runId: '4',
          methodName: 'Proposed',
          benchmarkName: 'CIFAR100',
          score: 0.76,
        },
      ],
      direction: 'maximize',
      bootstrapIterations: 300,
    });
    expect(rliable.benchmarks).toEqual(['CIFAR10', 'CIFAR100']);
    expect(rliable.methods[0]?.methodName).toBe('Proposed');
    expect(rliable.methods[0]?.iqm).toBeGreaterThan(1.04);
  });
});

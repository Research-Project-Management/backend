import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import {
  parseSearchSpace,
  suggestNextSweepTrial,
} from '@/modules/experiments/governance/domain/hpo.domain';
import {
  MOTPE_SYNTHETIC_KEY,
  parseSecondaryObjectives,
  scalarizeMultiObjectiveRuns,
} from '@/modules/experiments/governance/domain/hpo-multiobjective.domain';
import { exportRunsToFigure } from '@/modules/experiments/runs/domain/figure-export.domain';
import { buildGroupStatisticalTests } from '@/modules/experiments/runs/domain/statistics.domain';
import {
  applyHolmBonferroni,
  computeHedgesG,
  WelfordOnlineStats,
} from '@/modules/experiments/runs/domain/statistics-effect.domain';

describe('Experiments Complete Lifecycle & Level 4 Mathematical Engines', () => {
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

  it('projects multi-objective trials via ParEGO Augmented Tchebycheff MOTPE scalarization', () => {
    const secondaries = parseSecondaryObjectives([
      { key: 'latency_ms', direction: 'minimize', weight: 1 },
      { key: 'latency_ms', direction: 'maximize' }, // duplicate ignored
    ]);
    expect(secondaries).toEqual([
      { key: 'latency_ms', direction: 'minimize', weight: 1 },
    ]);

    const history: RunSummary[] = [
      // Balanced Pareto-optimal model (high f1 AND low latency)
      {
        id: asRunId('r-balanced'),
        experimentId: asExperimentId('e-1'),
        name: 'lora-r8',
        status: 'completed',
        isBaseline: false,
        isSota: true,
        hyperparameters: { rank: 8, lr: 2e-4 },
        summaryMetrics: { f1: 0.92, latency_ms: 14 },
      },
      // Heavy slow model
      {
        id: asRunId('r-slow'),
        experimentId: asExperimentId('e-1'),
        name: 'full-ft',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { rank: 64, lr: 5e-3 },
        summaryMetrics: { f1: 0.925, latency_ms: 95 },
      },
      // Dominated weak & slow model
      {
        id: asRunId('r-bad'),
        experimentId: asExperimentId('e-1'),
        name: 'bad-cfg',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { rank: 64, lr: 5e-2 },
        summaryMetrics: { f1: 0.65, latency_ms: 92 },
      },
    ];

    const scalarized = scalarizeMultiObjectiveRuns({
      completedRuns: history,
      primaryKey: 'f1',
      primaryDirection: 'maximize',
      secondaryObjectives: secondaries,
      trialIndex: 0, // deterministic equal weights [0.5, 0.5]
    });

    expect(scalarized.objectiveKey).toBe(MOTPE_SYNTHETIC_KEY);
    expect(scalarized.direction).toBe('minimize');
    const regrets = Object.fromEntries(
      scalarized.runs.map((r) => [r.id, r.summaryMetrics[MOTPE_SYNTHETIC_KEY]]),
    );
    // Balanced Pareto-optimal run must achieve strictly lowest Tchebycheff regret
    expect(regrets['r-balanced']).toBeLessThan(regrets['r-slow']);
    expect(regrets['r-balanced']).toBeLessThan(regrets['r-bad']);

    const space = parseSearchSpace({
      rank: { type: 'int', min: 4, max: 64, step: 4 },
      lr: { type: 'float', min: 1e-5, max: 1e-1, log: true },
    });
    const nextParams = suggestNextSweepTrial({
      searchSpace: space,
      completedRuns: scalarized.runs,
      totalTrialCount: 12,
      method: 'bayesian',
      objectiveKey: scalarized.objectiveKey,
      direction: scalarized.direction,
      seed: 7,
    });
    expect(typeof nextParams.rank).toBe('number');
    expect(typeof nextParams.lr).toBe('number');
  });

  it('exports multi-seed learning curves to PGFPlots (.tex) with shaded +/- std band and Vector SVG (.svg)', () => {
    const runs: RunSummary[] = [1, 2, 3].map((seed) => ({
      id: asRunId(`seed-${seed}`),
      experimentId: asExperimentId('e-fig'),
      name: `LoRA-seed-${seed}`,
      status: 'completed',
      isBaseline: false,
      isSota: true,
      hyperparameters: { rank: 16, seed },
      summaryMetrics: { val_loss: 0.22 + seed * 0.01 },
    }));

    const points = runs.flatMap((r, idx) => [
      { runId: r.id, key: 'val_loss', step: 1, value: 0.8 + idx * 0.02 },
      { runId: r.id, key: 'val_loss', step: 2, value: 0.45 + idx * 0.015 },
      { runId: r.id, key: 'val_loss', step: 3, value: 0.22 + idx * 0.01 },
    ]);

    const pgf = exportRunsToFigure(runs, points, {
      metricKey: 'val_loss',
      format: 'pgfplots',
      caption: 'Validation Loss Convergence',
      label: 'fig:val_loss',
      groupBySeed: true,
      targetPath: 'figures/val_loss.tex',
    });
    expect(pgf.extension).toBe('tex');
    expect(pgf.seriesCount).toBe(1);
    expect(pgf.content).toContain('\\begin{tikzpicture}');
    expect(pgf.content).toContain('\\begin{axis}');
    expect(pgf.content).toContain('fill opacity=0.14'); // shaded +/- 1 std band
    expect(pgf.content).toContain('\\label{fig:val_loss}');
    expect(pgf.latexSnippet).toContain('\\input{figures/val_loss.tex}');

    const svg = exportRunsToFigure(runs, points, {
      metricKey: 'val_loss',
      format: 'svg',
      caption: 'Validation Loss SVG',
      label: 'fig:val_loss_svg',
      groupBySeed: true,
      targetPath: 'figures/val_loss.svg',
    });
    expect(svg.extension).toBe('svg');
    expect(svg.content).toContain('<svg ');
    expect(svg.content).toContain('<polygon '); // shaded confidence band polygon
    expect(svg.content).toContain('<polyline ');
    expect(svg.latexSnippet).toContain('\\includegraphics');
    expect(svg.latexSnippet).toContain('figures/val_loss.svg');
  });
});

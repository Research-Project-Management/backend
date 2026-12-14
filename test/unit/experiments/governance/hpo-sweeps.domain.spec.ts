import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import { computeParameterImportance } from '@/modules/experiments/governance/domain/governance.domain';
import {
  evaluateAshaPruner,
  parsePrunerConfig,
  parseSearchSpace,
  suggestNextSweepTrial,
} from '@/modules/experiments/governance/domain/hpo.domain';
import {
  MOTPE_SYNTHETIC_KEY,
  parseSecondaryObjectives,
  scalarizeMultiObjectiveRuns,
} from '@/modules/experiments/governance/domain/hpo-multiobjective.domain';
import { findBestSweepRun } from '@/modules/experiments/runs/domain/analytics.domain';

describe('Experiment HPO Sweeps (TPE, ASHA, MOTPE & Constant Liar)', () => {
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

  it('finds best sweep run for maximize and minimize objectives and computes parameter correlation', () => {
    expect(findBestSweepRun(runs, 'f1', 'maximize')?.bestRunId).toBe('run-2');
    expect(findBestSweepRun(runs, 'loss', 'minimize')?.bestRunId).toBe('run-2');

    const importance = computeParameterImportance(
      [
        ...runs,
        {
          id: asRunId('run-3'),
          experimentId: asExperimentId('exp-1'),
          name: 'high_lr',
          status: 'completed',
          isBaseline: false,
          isSota: false,
          hyperparameters: { lr: 0.0003, batchSize: 16, seed: 99 },
          summaryMetrics: { f1: 0.96, loss: 0.21 },
        },
      ],
      'f1',
    );
    expect(importance).toEqual([{ key: 'lr', correlation: 1 }]);
  });

  it('guides hyperparameter search via TPE Expected Improvement and prunes bad trials via ASHA', () => {
    const searchSpace = parseSearchSpace({
      lr: { type: 'float', min: 1e-5, max: 1e-1, log: true },
      layers: { type: 'int', min: 2, max: 12, step: 2 },
      opt: { type: 'categorical', choices: ['adamw', 'sgd'] },
    });

    // Startup Halton sequence when completedRuns < nStartupTrials
    const startup = suggestNextSweepTrial({
      searchSpace,
      completedRuns: [],
      totalTrialCount: 0,
      method: 'bayesian',
      objectiveKey: 'f1',
      direction: 'maximize',
    });
    expect(typeof startup.lr).toBe('number');
    expect(['adamw', 'sgd']).toContain(startup.opt);

    // Feed 12 completed trials where lr around 1e-4 + adamw yields f1 ~ 0.94, while lr > 1e-2 + sgd yields ~ 0.50
    const history: RunSummary[] = Array.from({ length: 12 }, (_, idx) => {
      const isGood = idx < 4;
      const lr = isGood
        ? 0.0001 * (1 + idx * 0.1)
        : 0.03 * (1 + (idx % 3) * 0.5);
      const opt = isGood ? 'adamw' : 'sgd';
      return {
        id: asRunId(`t-${idx}`),
        experimentId: asExperimentId('exp-hpo'),
        name: `trial-${idx}`,
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr, layers: isGood ? 8 : 2, opt },
        summaryMetrics: {
          f1: isGood ? 0.94 - idx * 0.003 : 0.52 + (idx % 3) * 0.02,
        },
      };
    });

    const suggested = suggestNextSweepTrial({
      searchSpace,
      completedRuns: history,
      totalTrialCount: 12,
      method: 'bayesian',
      objectiveKey: 'f1',
      direction: 'maximize',
      seed: 12345,
    });
    expect(Number(suggested.lr)).toBeLessThan(0.005);
    expect(suggested.opt).toBe('adamw');

    // ASHA pruner at rung r_0 = 5, reductionFactor = 3
    const prunerCfg = parsePrunerConfig({
      enabled: true,
      minResource: 5,
      reductionFactor: 3,
    });
    const peers = [
      { step: 5, value: 0.88 },
      { step: 5, value: 0.85 },
      { step: 5, value: 0.72 },
      { step: 5, value: 0.61 },
      { step: 5, value: 0.55 },
      { step: 5, value: 0.49 },
    ];
    const pruned = evaluateAshaPruner({
      config: prunerCfg,
      direction: 'maximize',
      currentStep: 6,
      currentValue: 0.6,
      peerPointsAtStep: peers,
    });
    expect(pruned.shouldPrune).toBe(true);
    expect(pruned.rung).toBe(5);

    const kept = evaluateAshaPruner({
      config: prunerCfg,
      direction: 'maximize',
      currentStep: 6,
      currentValue: 0.9,
      peerPointsAtStep: peers,
    });
    expect(kept.shouldPrune).toBe(false);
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

  it('repels concurrent TPE suggestions via Constant Liar when pending trials exist', () => {
    const expId = asExperimentId('00000000-0000-0000-0000-000000000001');
    const mkRun = (id: string, lr: number, loss?: number): RunSummary => ({
      id: asRunId(id),
      experimentId: expId,
      name: id,
      status: loss !== undefined ? 'completed' : 'running',
      isBaseline: false,
      isSota: false,
      hyperparameters: { lr },
      summaryMetrics: loss !== undefined ? { loss } : {},
    });

    const completed = [
      mkRun('c1', 0.001, 0.12),
      mkRun('c2', 0.0012, 0.13),
      mkRun('c3', 0.01, 0.45),
      mkRun('c4', 0.02, 0.55),
      mkRun('c5', 0.05, 0.8),
      mkRun('c6', 0.08, 0.92),
      mkRun('c7', 0.0015, 0.14),
    ];
    const withoutPending = suggestNextSweepTrial({
      searchSpace: { lr: { type: 'float', min: 1e-4, max: 1e-1, log: true } },
      completedRuns: completed,
      totalTrialCount: 7,
      method: 'bayesian',
      objectiveKey: 'loss',
      direction: 'minimize',
      seed: 123,
    });
    const withPendingAtSameSpot = suggestNextSweepTrial({
      searchSpace: { lr: { type: 'float', min: 1e-4, max: 1e-1, log: true } },
      completedRuns: completed,
      pendingRuns: [
        mkRun('p1', Number(withoutPending.lr)),
        mkRun('p2', Number(withoutPending.lr)),
      ],
      totalTrialCount: 9,
      method: 'bayesian',
      objectiveKey: 'loss',
      direction: 'minimize',
      seed: 123,
    });
    expect(withPendingAtSameSpot.lr).not.toBe(withoutPending.lr);
  });
});

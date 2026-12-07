import { fromPartial } from '@total-typescript/shoehorn';
import {
  downsampleByMetricKey,
  downsampleLttb,
} from '@/modules/experiments/runs/domain/lttb.domain';
import {
  ACM_DOMAIN_SPECS,
  normalizeExperimentCode,
} from '@/modules/experiments/core/domain/experiment.domain';
import {
  buildCapsuleReadme,
  CapsuleManifestBuilder,
  computeParameterImportance,
  slugifyCapsuleName,
} from '@/modules/experiments/governance/domain/governance.domain';
import {
  compareRuns,
  computeExperimentComparisonMatrix,
  computeParetoFrontier,
  findBestSweepRun,
} from '@/modules/experiments/runs/domain/analytics.domain';
import { exportRunsToLatex } from '@/modules/experiments/runs/domain/latex-export.domain';
import { resolveMetricDirection } from '@/modules/experiments/runs/domain/metric-direction.domain';
import { buildRunMetricsMatrix } from '@/modules/experiments/runs/domain/metrics-matrix.domain';
import { canTransitionRunStatus } from '@/modules/experiments/runs/domain/run.domain';
import { RunRepository } from '@/modules/experiments/runs/run.repository';
import { RunService } from '@/modules/experiments/runs/run.service';
import {
  asExperimentId,
  asRunId,
  parseMetricMap,
  parseParamMap,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';

describe('Experiments Pure Domain', () => {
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

  it('parses param and metric maps safely without throwing', () => {
    expect(
      parseParamMap({ lr: 1e-4, bad: { nested: true }, ok: 'adam' }),
    ).toEqual({
      lr: 1e-4,
      ok: 'adam',
    });
    expect(parseMetricMap({ f1: 0.9, nan: Number.NaN, str: 'x' })).toEqual({
      f1: 0.9,
    });
  });

  it('enforces run lifecycle transitions and normalizes experiment code', () => {
    expect(canTransitionRunStatus('running', 'completed')).toBe(true);
    expect(canTransitionRunStatus('completed', 'running')).toBe(false);
    expect(normalizeExperimentCode(' exp 01/v2 ')).toBe('EXP-01-V2');
  });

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

  it('exports LaTeX table highlighting best (\\textbf) and runner-up (\\underline) respecting metric direction', () => {
    const threeRuns: RunSummary[] = [
      ...runs,
      {
        id: asRunId('run-3'),
        experimentId: asExperimentId('exp-1'),
        name: 'runner_up_adapter',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { lr: 0.00015, batchSize: 16 },
        summaryMetrics: { f1: 0.86, val_loss: 0.35, loss: 0.36 },
      },
    ];
    const enrichedRuns: RunSummary[] = [
      {
        ...threeRuns[0],
        summaryMetrics: { f1: 0.82, val_loss: 0.48, loss: 0.45 },
      },
      {
        ...threeRuns[1],
        summaryMetrics: { f1: 0.89, val_loss: 0.29, loss: 0.31 },
      },
      threeRuns[2],
    ];

    const latex = exportRunsToLatex(enrichedRuns, {
      style: 'booktabs',
      metricKeys: ['f1', 'val_loss'],
      caption: 'Main Results',
    });
    expect(latex).toContain('\\toprule');
    // f1 (maximize): best 0.8900 -> \textbf, secondBest 0.8600 -> \underline, third 0.8200 plain
    expect(latex).toContain('\\textbf{0.8900}');
    expect(latex).toContain('\\underline{0.8600}');
    expect(latex).toContain('0.8200');
    // val_loss (minimize): best 0.2900 -> \textbf, secondBest 0.3500 -> \underline, third 0.4800 plain
    expect(latex).toContain('\\textbf{0.2900}');
    expect(latex).toContain('\\underline{0.3500}');
  });

  it('projects multi-run Step × (RunId × MetricKey) matrix in 2 queries without N+1', async () => {
    const findByIds = jest.fn().mockResolvedValue([
      { id: 'r-1', spaceId: 'sp-1' },
      { id: 'r-2', spaceId: 'sp-1' },
    ]);
    const listMetricsForRuns = jest.fn().mockResolvedValue([
      { runId: 'r-1', key: 'loss', step: 1, value: 0.9 },
      { runId: 'r-1', key: 'loss', step: 2, value: 0.5 },
      { runId: 'r-2', key: 'loss', step: 1, value: 0.8 },
      { runId: 'r-2', key: 'loss', step: 2, value: 0.3 },
      { runId: 'r-2', key: 'f1', step: 2, value: 0.91 },
    ]);

    const repo = fromPartial<RunRepository>({
      findByIds,
      listMetricsForRuns,
    });
    const service = new RunService(repo);
    const matrix = await service.getMetricsMatrix('sp-1', [
      'r-1',
      'r-2',
      'r-deleted',
    ]);

    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(listMetricsForRuns).toHaveBeenCalledTimes(1);
    expect(listMetricsForRuns).toHaveBeenCalledWith(['r-1', 'r-2'], undefined);

    expect(matrix.runIds).toEqual(['r-1', 'r-2']);
    expect(matrix.metricKeys).toEqual(['f1', 'loss']);
    expect(matrix.steps).toEqual([
      { step: 1, values: { 'r-1': { loss: 0.9 }, 'r-2': { loss: 0.8 } } },
      {
        step: 2,
        values: { 'r-1': { loss: 0.5 }, 'r-2': { loss: 0.3, f1: 0.91 } },
      },
    ]);
    expect(matrix.summaries['r-1'].loss).toEqual({
      min: 0.5,
      max: 0.9,
      lastValue: 0.5,
      lastStep: 2,
      count: 2,
    });
    expect(matrix.summaries['r-2'].loss).toEqual({
      min: 0.3,
      max: 0.8,
      lastValue: 0.3,
      lastStep: 2,
      count: 2,
    });
    expect(buildRunMetricsMatrix([], []).steps).toEqual([]);
  });

  it('builds capsule manifest and scores reproducibility completeness', () => {
    const manifest = new CapsuleManifestBuilder()
      .withRun({
        id: asRunId('run-2'),
        name: 'proposed_lora',
        status: 'completed',
        hyperparameters: { lr: 0.0002 },
        summaryMetrics: { f1: 0.89 },
      })
      .withCode({ gitBranch: 'main', gitCommit: 'abc1234' })
      .withEnvironment({ pythonVersion: '3.11' })
      .withArtifacts([])
      .build();

    expect(manifest.completeness.score).toBe(80);
    expect(manifest.completeness.missing).toEqual(['artifacts']);

    expect(slugifyCapsuleName('PhoBERT LoRA Repro v1!')).toBe(
      'phobert-lora-repro-v1',
    );
    const readme = buildCapsuleReadme({
      name: 'PhoBERT LoRA Repro v1',
      gitCommit: 'abc1234',
      baseImage: 'pytorch/pytorch:2.4.0-cuda12.1',
      pythonVersion: '3.11',
      cudaVersion: '12.1',
      dockerDigest: 'sha256:deadbeef',
      manifest,
    });
    expect(readme).toContain(
      '# Reproducibility Capsule: PhoBERT LoRA Repro v1',
    );
    expect(readme).toContain('git checkout abc1234');
    expect(readme).toContain('docker pull pytorch/pytorch:2.4.0-cuda12.1');
    expect(readme).toContain('| `lr` | `0.0002` |');
    expect(readme).toContain('| `f1` | `0.89` |');
  });

  it('registers all 6 ACM CCS IT domains and infers minimize directions across domains', () => {
    expect(Object.keys(ACM_DOMAIN_SPECS)).toEqual([
      'ai-ml',
      'systems',
      'networks',
      'databases',
      'security',
      'software-eng',
    ]);
    expect(resolveMetricDirection('p95_latency_ms')).toBe('minimize');
    expect(resolveMetricDirection('avg_rtt_ms')).toBe('minimize');
    expect(resolveMetricDirection('packet_loss_pct')).toBe('minimize');
    expect(resolveMetricDirection('false_positive_rate')).toBe('minimize');
    expect(resolveMetricDirection('recall_at_10')).toBe('maximize');
  });

  it('downsamples high-frequency curves via LTTB preserving endpoints and outlier spikes', () => {
    const rawCurve = Array.from({ length: 1000 }, (_, idx) => ({
      step: idx + 1,
      value: idx + 1 === 437 ? 99.5 : 1 / Math.sqrt(idx + 1),
    }));

    const sampled = downsampleLttb(rawCurve, 40);
    expect(sampled).toHaveLength(40);
    expect(sampled[0]).toEqual(rawCurve[0]);
    expect(sampled[sampled.length - 1]).toEqual(rawCurve[rawCurve.length - 1]);
    expect(sampled.some((pt) => pt.step === 437 && pt.value === 99.5)).toBe(
      true,
    );

    const multiKey = downsampleByMetricKey(
      [
        ...rawCurve.map((p) => ({ key: 'loss', step: p.step, value: p.value })),
        ...rawCurve
          .slice(0, 10)
          .map((p) => ({ key: 'f1', step: p.step, value: p.value })),
      ],
      25,
    );
    expect(multiKey.filter((p) => p.key === 'loss')).toHaveLength(25);
    expect(multiKey.filter((p) => p.key === 'f1')).toHaveLength(10);
  });
});

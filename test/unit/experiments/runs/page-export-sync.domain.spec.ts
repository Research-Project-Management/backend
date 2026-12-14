import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import { exportRunsToFigure } from '@/modules/experiments/runs/domain/figure-export.domain';
import { exportRunsToLatex } from '@/modules/experiments/runs/domain/latex-export.domain';
import { exportRunsToLatexMacros } from '@/modules/experiments/runs/domain/latex-macros.domain';
import { evaluatePageSyncDrift } from '@/modules/experiments/runs/domain/page-drift.domain';
import { compareSeedDistributions } from '@/modules/experiments/runs/domain/statistics.domain';

describe('Experiment Pages Export (LaTeX/PGFPlots/SVG/Macros) & Drift Detection', () => {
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

  it('exports multi-seed grouped LaTeX tables with \\pm, significance markers, and siunitx', () => {
    const multiSeedRuns: RunSummary[] = [
      ...[1, 2, 3].map((s, idx) => ({
        id: asRunId(`b-${s}`),
        experimentId: asExperimentId('e-1'),
        name: `PhoBERT-base-seed-${s}`,
        status: 'completed' as const,
        isBaseline: true,
        isSota: false,
        hyperparameters: { lr: 1e-4, seed: s },
        summaryMetrics: {
          f1: 0.82 + idx * 0.002,
          val_loss: 0.45 - idx * 0.005,
        },
      })),
      ...[1, 2, 3].map((s, idx) => ({
        id: asRunId(`p-${s}`),
        experimentId: asExperimentId('e-1'),
        name: `LoRA-Adapter-seed-${s}`,
        status: 'completed' as const,
        isBaseline: false,
        isSota: true,
        hyperparameters: { lr: 2e-4, rank: 16, seed: s },
        summaryMetrics: {
          f1: 0.92 + idx * 0.002,
          val_loss: 0.25 - idx * 0.004,
        },
      })),
    ];

    const stdLatex = exportRunsToLatex(multiSeedRuns, {
      style: 'booktabs',
      metricKeys: ['f1', 'val_loss'],
      groupBySeed: true,
      includeSignificance: true,
    });
    expect(stdLatex).toContain('PhoBERT-base ($n=3$)');
    expect(stdLatex).toContain('LoRA-Adapter ($n=3$)');
    expect(stdLatex).toContain('\\pm');
    expect(stdLatex).toContain('^{\\dagger}');
    expect(stdLatex).toContain("Welch's $t$-test");

    const siLatex = exportRunsToLatex(multiSeedRuns, {
      style: 'booktabs',
      metricKeys: ['f1'],
      groupBySeed: true,
      useSiunitx: true,
    });
    expect(siLatex).toContain('% Requires \\usepackage{siunitx}');
    expect(siLatex).toContain('\\num{');
  });

  it('escapes adversarial LaTeX characters once and handles disjoint metrics and n=1/zero-variance seed groups', () => {
    const runs: RunSummary[] = [
      {
        id: asRunId('r-base-1'),
        experimentId: asExperimentId('e-1'),
        name: 'ResNet_50 #1 (100% & ~2^3 \\alpha)-seed1',
        status: 'completed',
        isBaseline: true,
        isSota: false,
        hyperparameters: { arch: 'resnet', seed: 1 },
        summaryMetrics: { 'val_acc_%': 0.85 },
      },
      {
        id: asRunId('r-base-2'),
        experimentId: asExperimentId('e-1'),
        name: 'ResNet_50 #1 (100% & ~2^3 \\alpha)-seed2',
        status: 'completed',
        isBaseline: true,
        isSota: false,
        hyperparameters: { arch: 'resnet', seed: 2 },
        summaryMetrics: { 'val_acc_%': 0.85 },
      },
      {
        id: asRunId('r-cand-1'),
        experimentId: asExperimentId('e-1'),
        name: 'ViT_B/16 #2 $pro$-seed1',
        status: 'completed',
        isBaseline: false,
        isSota: true,
        hyperparameters: { arch: 'vit', seed: 1 },
        summaryMetrics: { 'val_acc_%': 0.91, latency_ms: 12.5 },
      },
    ];

    const tex = exportRunsToLatex(runs, {
      style: 'booktabs',
      metricKeys: ['val_acc_%', 'latency_ms'],
      caption: '100% & ~check^2 \\path',
      groupBySeed: true,
      highlightBest: true,
    });

    expect(tex).toContain('val\\_acc\\_\\%');
    expect(tex).toContain('\\textbackslash{}alpha');
    expect(tex).not.toContain('\\textbackslash\\{\\}');
    expect(tex).toContain('\\textasciitilde{}');
    expect(tex).toContain('\\textasciicircum{}');
    expect(tex).toContain('--');

    const cmpZeroVar = compareSeedDistributions({
      metricKey: 'val_acc_%',
      direction: 'maximize',
      candidateValues: [0.91, 0.91, 0.91],
      baselineValues: [0.85, 0.85, 0.85],
    });
    expect(Number.isFinite(cmpZeroVar.meanDelta)).toBe(true);
    expect(cmpZeroVar.significanceTier).toBe('p<0.01');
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

  it('exports LaTeX prose macros from best and seed-grouped runs', () => {
    const expId = asExperimentId('00000000-0000-0000-0000-000000000001');
    const macros = exportRunsToLatexMacros([
      {
        id: asRunId('r1'),
        experimentId: expId,
        name: 'ResNet-seed1',
        status: 'completed',
        isBaseline: false,
        isSota: true,
        hyperparameters: { seed: 1 },
        summaryMetrics: { val_acc: 0.942 },
      },
      {
        id: asRunId('r2'),
        experimentId: expId,
        name: 'ResNet-seed2',
        status: 'completed',
        isBaseline: false,
        isSota: false,
        hyperparameters: { seed: 2 },
        summaryMetrics: { val_acc: 0.938 },
      },
    ]);
    expect(macros).toContain('\\providecommand{\\expBestValAcc}');
    expect(macros).toContain('\\providecommand{\\expGroupResnetValAcc}');
  });

  it('detects page table drift across trashed runs, modified metrics, and new SOTA runs', () => {
    const baseRun: RunSummary = {
      id: asRunId('r-1'),
      experimentId: asExperimentId('e-1'),
      name: 'baseline',
      status: 'completed',
      isBaseline: true,
      isSota: false,
      hyperparameters: {},
      summaryMetrics: { f1: 0.85 },
    };

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: ['r-1'],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun],
      }).driftStatus,
    ).toBe('up_to_date');

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: ['r-1'],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [],
        allExperimentCompletedRuns: [],
      }).driftStatus,
    ).toBe('trashed_run');

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: ['r-1'],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h2',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun],
      }).driftStatus,
    ).toBe('metrics_changed');

    const betterRun: RunSummary = {
      ...baseRun,
      id: asRunId('r-2'),
      summaryMetrics: { f1: 0.91 },
    };
    const newSota = evaluatePageSyncDrift({
      syncedRunIds: ['r-1'],
      metricKeys: ['f1'],
      syncedContentHash: 'h1',
      regeneratedContentHash: 'h1',
      activeSyncedRuns: [baseRun],
      allExperimentCompletedRuns: [baseRun, betterRun],
    });
    expect(newSota.driftStatus).toBe('new_sota_available');
    expect(newSota.candidateBetterRunIds).toEqual(['r-2']);
  });
});

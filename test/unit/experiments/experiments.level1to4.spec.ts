import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import {
  buildCapsuleArchiveFileMap,
  evaluateAcmCapsuleRubric,
} from '@/modules/experiments/governance/domain/capsule-archive.domain';
import { CapsuleManifestBuilder } from '@/modules/experiments/governance/domain/governance.domain';
import {
  evaluateAshaPruner,
  parsePrunerConfig,
  parseSearchSpace,
  suggestNextSweepTrial,
} from '@/modules/experiments/governance/domain/hpo.domain';
import { exportRunsToLatex } from '@/modules/experiments/runs/domain/latex-export.domain';
import { evaluateManuscriptSyncDrift } from '@/modules/experiments/runs/domain/manuscript-drift.domain';
import {
  isRunStalled,
  normalizeRunTags,
} from '@/modules/experiments/runs/domain/run.domain';
import {
  compareSeedDistributions,
  computeBootstrapDeltaCi,
  computeInterquartileMean,
  computeWelchTTest,
} from '@/modules/experiments/runs/domain/statistics.domain';

describe('Experiments Level 1–4 Mathematical & Scientific Domain', () => {
  it('normalizes run tags and detects stalled running leases accurately', () => {
    expect(
      normalizeRunTags(['  Camera Ready! ', 'Ablation', 'ablation', 'seed:42']),
    ).toEqual(['camera-ready', 'ablation', 'seed:42']);

    const started = new Date('2026-12-06T10:00:00Z');
    const recentBeat = new Date('2026-12-06T10:10:00Z');
    const now = new Date('2026-12-06T10:20:00Z');

    expect(
      isRunStalled({
        status: 'running',
        startedAt: started,
        lastHeartbeatAt: recentBeat,
        now,
        timeoutMs: 15 * 60 * 1000,
      }),
    ).toBe(false);

    expect(
      isRunStalled({
        status: 'running',
        startedAt: started,
        lastHeartbeatAt: started,
        now,
        timeoutMs: 15 * 60 * 1000,
      }),
    ).toBe(true);

    expect(
      isRunStalled({
        status: 'completed',
        startedAt: started,
        lastHeartbeatAt: started,
        now,
        timeoutMs: 1000,
      }),
    ).toBe(false);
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

  it('scores ACM v1.1 Functional & Reusable badges and generates self-contained Capsule archive files', () => {
    const rubric = evaluateAcmCapsuleRubric({
      gitCommit: '9f8e7d6',
      baseImage: 'pytorch/pytorch:2.5.0-cuda12.4',
      pythonVersion: '3.12',
      hasHyperparameters: true,
      hasSummaryMetrics: true,
      hasArtifacts: true,
      allArtifactsVerifiedSha256: true,
      hasReproCommand: true,
      hasEnvLock: true,
      hasVerifiedProtocol: true,
    });
    expect(rubric.functionalScore).toBe(100);
    expect(rubric.reusableScore).toBe(100);
    expect(rubric.badges).toEqual([
      'artifacts_functional',
      'artifacts_reusable',
    ]);

    const manifest = new CapsuleManifestBuilder()
      .withRun({
        id: asRunId('r-1'),
        name: 'sota-run',
        status: 'completed',
        hyperparameters: { lr: 2e-4 },
        summaryMetrics: { f1: 0.93 },
      })
      .withCode({ gitBranch: 'main', gitCommit: '9f8e7d6' })
      .withEnvironment({ baseImage: 'pytorch:2.5', pythonVersion: '3.12' })
      .withArtifacts([
        {
          id: 'a-1',
          kind: 'checkpoint',
          name: 'model',
          version: 'v1',
          role: 'output',
          sha256: 'deadbeef00112233',
        },
      ])
      .withRubricFlags({
        hasReproCommand: true,
        hasEnvLock: true,
        hasVerifiedProtocol: true,
      })
      .build();

    const files = buildCapsuleArchiveFileMap({
      capsuleName: 'NeurIPS Repro',
      filenameSlug: 'neurips-repro',
      manifest,
      readmeMarkdown: '# Repro\n',
      reproCommand: 'python eval.py --ckpt artifacts/model-v1',
      gitDiffPatch: 'diff --git a/train.py b/train.py\n',
      envLockText: 'torch==2.5.0\n',
    });

    expect(Object.keys(files).sort()).toEqual([
      'neurips-repro/CITATION.cff',
      'neurips-repro/README.md',
      'neurips-repro/SHA256SUMS',
      'neurips-repro/capsule.json',
      'neurips-repro/git.patch',
      'neurips-repro/references.bib',
      'neurips-repro/reproduce.sh',
      'neurips-repro/requirements.lock.txt',
      'neurips-repro/ro-crate-metadata.json',
      'neurips-repro/verify_repro.py',
    ]);
    expect(files['neurips-repro/references.bib']).toContain('@misc{');
    expect(files['neurips-repro/references.bib']).toContain('NeurIPS');
    expect(files['neurips-repro/reproduce.sh']).toContain(
      'git apply git.patch',
    );
    expect(files['neurips-repro/SHA256SUMS']).toContain('deadbeef00112233');
  });

  it('detects manuscript table drift across trashed runs, modified metrics, and new SOTA runs', () => {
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
      evaluateManuscriptSyncDrift({
        syncedRunIds: ['r-1'],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun],
      }).driftStatus,
    ).toBe('up_to_date');

    expect(
      evaluateManuscriptSyncDrift({
        syncedRunIds: ['r-1'],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [],
        allExperimentCompletedRuns: [],
      }).driftStatus,
    ).toBe('trashed_run');

    expect(
      evaluateManuscriptSyncDrift({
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
    const newSota = evaluateManuscriptSyncDrift({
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

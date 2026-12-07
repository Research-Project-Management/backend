import { unzipSync, strFromU8 } from 'fflate';
import { buildCapsuleArchiveFileMap } from '@/modules/experiments/governance/domain/capsule-archive.domain';
import { suggestNextSweepTrial } from '@/modules/experiments/governance/domain/hpo.domain';
import {
  computeAuditChainHash,
  evaluateCapsuleAttestation,
  verifyAuditHashChain,
} from '@/modules/experiments/governance/domain/rocrate-attestation.domain';
import {
  buildInstallablePythonSdkPackageFiles,
  buildInstallablePythonSdkZipBuffer,
} from '@/modules/experiments/ingestion/domain/sdk-package.domain';
import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import {
  computeCalibrationEce,
  computeTrapezoidalAuc,
  diagnoseHistogramHealth,
  diffEvaluationSamples,
  summarizeConfusionMatrix,
} from '@/modules/experiments/runs/domain/evaluations.domain';
import { exportRunsToLatexMacros } from '@/modules/experiments/runs/domain/latex-macros.domain';
import {
  extractM4PointsFromChunkHeaders,
  packMetricPointsIntoChunks,
  unpackFullPointsFromChunks,
} from '@/modules/experiments/runs/domain/metric-chunks.domain';
import {
  clusterDistributedRuns,
  evaluateRunFilterPredicates,
  parseDynamicSortBy,
  parseRunFilterExpression,
} from '@/modules/experiments/runs/domain/run-query.domain';
import {
  computeTostEquivalence,
  estimateRequiredSeedsPower,
} from '@/modules/experiments/runs/domain/statistics-power-tost.domain';
import { computeRliableMultiBenchmarkReport } from '@/modules/experiments/runs/domain/statistics-rliable.domain';

describe('Experiments True Level 4 Domain & SDK Verification', () => {
  it('packs time-series into 256-point chunks and preserves exact M4 spikes from headers without unpacking', () => {
    const rawPoints = Array.from({ length: 700 }, (_, i) => ({
      step: i,
      value: i === 333 ? 98.75 : i === 512 ? -12.5 : Math.sin(i * 0.05),
    }));

    const firstBatch = packMetricPointsIntoChunks({
      key: 'train/loss',
      incoming: rawPoints.slice(0, 300),
      capacity: 256,
    });
    expect(firstBatch.createdChunks).toHaveLength(2);
    expect(firstBatch.createdChunks[0]?.pointCount).toBe(256);
    expect(firstBatch.createdChunks[1]?.pointCount).toBe(44);

    const secondBatch = packMetricPointsIntoChunks({
      key: 'train/loss',
      incoming: rawPoints.slice(300),
      existingTail: firstBatch.createdChunks[1],
      capacity: 256,
    });
    expect(secondBatch.updatedTail?.pointCount).toBe(256);

    const allChunks = [
      firstBatch.createdChunks[0]!,
      secondBatch.updatedTail!,
      ...secondBatch.createdChunks,
    ];
    const unpacked = unpackFullPointsFromChunks(allChunks);
    expect(unpacked).toHaveLength(700);

    const m4Extrema = extractM4PointsFromChunkHeaders(allChunks);
    expect(m4Extrema.some((p) => p.step === 333 && p.value === 98.75)).toBe(
      true,
    );
    expect(m4Extrema.some((p) => p.step === 512 && p.value === -12.5)).toBe(
      true,
    );
    expect(m4Extrema.length).toBeLessThanOrEqual(allChunks.length * 4);
  });

  it('parses scientific query expressions, blocks SQL injection keys, and clusters DDP ranks', () => {
    expect(parseDynamicSortBy('metric:val/loss')).toEqual({
      kind: 'metric',
      key: 'val/loss',
    });
    expect(parseDynamicSortBy('metric:loss; DROP TABLE runs--')).toEqual({
      kind: 'column',
      field: 'createdAt',
    });

    const preds = parseRunFilterExpression(
      'metrics.val_loss < 0.25 AND params.lr <= 0.001 AND tags CONTAINS ablation AND rank = 0',
    );
    expect(preds).toHaveLength(4);

    const matches = evaluateRunFilterPredicates(
      {
        status: 'completed',
        tags: ['camera-ready', 'ablation-v2'],
        nodeRank: 0,
        summaryMetrics: { val_loss: 0.19 },
        hyperparameters: { lr: 0.0005 },
      },
      preds,
    );
    expect(matches).toBe(true);

    const clustered = clusterDistributedRuns([
      {
        id: 'r-rank1',
        distributedGroup: 'ddp-job-1',
        worldSize: 4,
        nodeRank: 1,
      },
      {
        id: 'r-rank0',
        distributedGroup: 'ddp-job-1',
        worldSize: 4,
        nodeRank: 0,
      },
      { id: 'r-solo', distributedGroup: null, worldSize: 1, nodeRank: null },
    ]);
    expect(clustered).toHaveLength(2);
    const ddpCluster = clustered.find((c) => c.isDistributed);
    expect(ddpCluster?.primary.id).toBe('r-rank0');
    expect(ddpCluster?.worldSize).toBe(4);
  });

  it('evaluates multimodal confusion matrices, PR/calibration curves, gradient histograms, and sample diffs', () => {
    const cm = summarizeConfusionMatrix({
      labels: ['cat', 'dog'],
      matrix: [
        [45, 5],
        [3, 47],
      ],
    });
    expect(cm.accuracy).toBe(0.92);
    expect(cm.macroF1).toBeGreaterThan(0.91);

    expect(
      computeTrapezoidalAuc([
        { x: 0, y: 0 },
        { x: 0, y: 1 },
        { x: 1, y: 1 },
      ]),
    ).toBe(1);
    expect(
      computeCalibrationEce([
        { x: 0.8, y: 0.8, count: 50 },
        { x: 0.4, y: 0.5, count: 50 },
      ]),
    ).toBeCloseTo(0.05, 4);

    expect(
      diagnoseHistogramHealth({
        binEdges: [-2000, 0, 2500],
        counts: [1, 10, 2],
        min: -2000,
        max: 2500,
      }),
    ).toBe('exploding');
    expect(
      diagnoseHistogramHealth({
        binEdges: [-1e-8, 0, 1e-8],
        counts: [0, 100, 0],
        min: 0,
        max: 0,
        std: 0,
      }),
    ).toBe('vanishing');

    const sampleDiff = diffEvaluationSamples({
      baselineRows: [
        {
          sampleId: 's1',
          input: 'q1',
          target: 'A',
          prediction: 'B',
          slice: 'hard',
        },
        {
          sampleId: 's2',
          input: 'q2',
          target: 'A',
          prediction: 'A',
          slice: 'easy',
        },
      ],
      candidateRows: [
        {
          sampleId: 's1',
          input: 'q1',
          target: 'A',
          prediction: 'A',
          slice: 'hard',
        },
        {
          sampleId: 's2',
          input: 'q2',
          target: 'A',
          prediction: 'C',
          slice: 'easy',
        },
      ],
    });
    expect(sampleDiff.improvements).toBe(1);
    expect(sampleDiff.regressions).toBe(1);
    expect(sampleDiff.sliceBreakdown).toHaveLength(2);
  });

  it('repels concurrent TPE suggestions via Constant Liar and computes TOST, Power, and rliable IQM', () => {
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

  it('generates RO-Crate 1.1 JSON-LD, verifier CLI, tamper-evident audit chains, prose macros, and installable SDK ZIP', () => {
    const archiveFiles = buildCapsuleArchiveFileMap({
      capsuleName: 'NeurIPS L4 Capsule',
      filenameSlug: 'neurips-l4',
      readmeMarkdown: '# Repro\n',
      reproCommand: 'python train.py --seed 42',
      manifest: {
        schemaVersion: '1.0',
        generatedAt: '2026-12-07T00:00:00.000Z',
        run: { name: 'resnet-seed42' },
        code: { gitCommit: 'abcdef123456' },
        environment: { baseImage: 'pytorch/pytorch:2.5' },
        artifacts: [{ name: 'weights', version: 'v1', sha256: 'deadbeef' }],
      },
    });
    expect(archiveFiles['neurips-l4/ro-crate-metadata.json']).toContain(
      'https://w3id.org/ro/crate/1.1/context',
    );
    expect(archiveFiles['neurips-l4/verify_repro.py']).toContain(
      'attestationHash',
    );

    const attPass = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { acc: 0.94 },
      observedMetrics: { acc: 0.939 },
      tolerance: 0.01,
      verifiedAtIso: '2026-12-07T00:00:00.000Z',
    });
    expect(attPass.status).toBe('verified');

    const attFail = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { acc: 0.94 },
      observedMetrics: { acc: 0.81 },
      tolerance: 0.01,
      verifiedAtIso: '2026-12-07T00:00:00.000Z',
    });
    expect(attFail.status).toBe('failed');

    const e1Base = {
      prevHash: 'GENESIS',
      spaceId: 's1',
      entityType: 'run',
      entityId: 'r1',
      actorId: 'u1',
      action: 'run.frozen',
      details: { ok: true },
      createdAtIso: '2026-12-07T01:00:00.000Z',
    };
    const h1 = computeAuditChainHash(e1Base);
    const e2Base = {
      prevHash: h1,
      spaceId: 's1',
      entityType: 'capsule',
      entityId: 'c1',
      actorId: 'u1',
      action: 'capsule.attested.verified',
      details: { drift: 0.001 },
      createdAtIso: '2026-12-07T01:05:00.000Z',
    };
    const h2 = computeAuditChainHash(e2Base);

    expect(
      verifyAuditHashChain([
        { ...e1Base, entryHash: h1 },
        { ...e2Base, entryHash: h2 },
      ]).valid,
    ).toBe(true);
    expect(
      verifyAuditHashChain([
        { ...e1Base, details: { ok: false }, entryHash: h1 },
        { ...e2Base, entryHash: h2 },
      ]).valid,
    ).toBe(false);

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

    const pkgFiles = buildInstallablePythonSdkPackageFiles(
      'https://flux.example',
    );
    expect(pkgFiles['flux-exp/pyproject.toml']).toContain(
      'flux-exp = "flux_exp.cli:main"',
    );
    const zipBuf = buildInstallablePythonSdkZipBuffer('https://flux.example');
    const unzipped = unzipSync(new Uint8Array(zipBuf));
    expect(strFromU8(unzipped['flux-exp/flux_exp/__init__.pyi'])).toContain(
      'def log_confusion_matrix',
    );
    expect(strFromU8(unzipped['flux-exp/flux_exp/cli.py'])).toContain(
      'sync_spool_dir',
    );
  });
});

import { fromPartial } from '@total-typescript/shoehorn';
import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import { evaluateCapsuleAttestation } from '@/modules/experiments/governance/domain/rocrate-attestation.domain';
import {
  completeIngestedArtifact,
  presignIngestedArtifact,
} from '@/modules/experiments/ingestion/ingestion-cas.service';
import type { IngestionRepository } from '@/modules/experiments/ingestion/ingestion.repository';
import { exportRunsToLatex } from '@/modules/experiments/runs/domain/latex-export.domain';
import { evaluatePageSyncDrift } from '@/modules/experiments/runs/domain/page-drift.domain';
import { computeTostEquivalence } from '@/modules/experiments/runs/domain/statistics-power-tost.domain';
import { compareSeedDistributions } from '@/modules/experiments/runs/domain/statistics.domain';
import type { EvaluationsRepository } from '@/modules/experiments/runs/evaluations.repository';
import { EvaluationsService } from '@/modules/experiments/runs/evaluations.service';
import type { RunService } from '@/modules/experiments/runs/run.service';
import type { IFilesPort } from '@/modules/files/types/files.type';

describe('Experiments Edge Cases & Scientific Guardrails', () => {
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

  it('normalizes SDK eval_samples aliases and numeric target/prediction pairs in compareRunSamples', async () => {
    const findLatestSampleSet = jest
      .fn()
      .mockResolvedValueOnce({
        payload: {
          samples: [
            {
              id: 'ex-1',
              prompt: '6*7?',
              groundTruth: 42,
              output: 41,
              slice: 'math',
            },
            {
              id: 'ex-2',
              prompt: '9+1?',
              groundTruth: 10,
              output: 10,
              slice: 'math',
            },
            {
              sample_id: 'ex-3',
              question: 'Capital?',
              expected: 'Hanoi',
              predicted: 'HCM',
              slice: 'geo',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        payload: {
          samples: [
            {
              id: 'ex-1',
              prompt: '6*7?',
              groundTruth: 42,
              output: 42,
              slice: 'math',
            },
            {
              id: 'ex-2',
              prompt: '9+1?',
              groundTruth: 10,
              output: 9,
              slice: 'math',
            },
            {
              sample_id: 'ex-3',
              question: 'Capital?',
              expected: 'Hanoi',
              predicted: 'Hue',
              slice: 'geo',
            },
          ],
        },
      });

    const service = new EvaluationsService(
      fromPartial<EvaluationsRepository>({ findLatestSampleSet }),
      fromPartial<RunService>({}),
    );

    const diff = await service.compareRunSamples({
      spaceId: 's-1',
      baselineRunId: 'run-base',
      candidateRunId: 'run-cand',
    });

    expect(diff.totalMatched).toBe(3);
    expect(diff.improvements).toBe(1);
    expect(diff.regressions).toBe(1);
    expect(diff.persistentErrors).toBe(1);
    expect(diff.sliceBreakdown).toHaveLength(2);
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

  it('detects all page drift transitions and capsule attestation failure modes', () => {
    const baseRun: RunSummary = {
      id: asRunId('r-sync-1'),
      experimentId: asExperimentId('exp-1'),
      name: 'base',
      status: 'completed',
      isBaseline: true,
      isSota: false,
      hyperparameters: {},
      summaryMetrics: { f1: 0.85 },
    };
    const betterRun: RunSummary = {
      id: asRunId('r-new-sota'),
      experimentId: asExperimentId('exp-1'),
      name: 'new-sota',
      status: 'completed',
      isBaseline: false,
      isSota: true,
      hyperparameters: {},
      summaryMetrics: { f1: 0.93 },
    };

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: [baseRun.id],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun],
      }).driftStatus,
    ).toBe('up_to_date');

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: [baseRun.id],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h2-edited',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun],
      }).driftStatus,
    ).toBe('metrics_changed');

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: [baseRun.id],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [baseRun],
        allExperimentCompletedRuns: [baseRun, betterRun],
      }).driftStatus,
    ).toBe('new_sota_available');

    expect(
      evaluatePageSyncDrift({
        syncedRunIds: [baseRun.id],
        metricKeys: ['f1'],
        syncedContentHash: 'h1',
        regeneratedContentHash: 'h1',
        activeSyncedRuns: [],
        allExperimentCompletedRuns: [betterRun],
      }).driftStatus,
    ).toBe('trashed_run');

    const badMetrics = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { acc: 0.94, f1: 0.92 },
      observedMetrics: { acc: 0.72 },
      checksumsPassed: true,
      tolerance: 0.02,
      verifiedAtIso: '2026-12-08T00:00:00.000Z',
    });
    expect(badMetrics.status).toBe('failed');
    expect(badMetrics.metricsPassed).toBe(false);
    expect(badMetrics.missingKeys).toEqual(['f1']);

    const badChecksum = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { acc: 0.94 },
      observedMetrics: { acc: 0.94 },
      checksumsPassed: false,
      tolerance: 0.02,
      verifiedAtIso: '2026-12-08T00:00:00.000Z',
    });
    expect(badChecksum.status).toBe('failed');
    expect(badChecksum.checksumsPassed).toBe(false);
  });

  it('preserves client sha256 over unverified placeholder hashes and deduplicates via space artifact CAS fallback', async () => {
    const clientSha = 'a'.repeat(64);
    const placeholderSha = 'f'.repeat(64);
    const persistUploadedArtifact = jest
      .fn()
      .mockImplementation(async (inp: { name: string; sha256: string }) => ({
        id: 'art-1',
        spaceId: 's-1',
        kind: 'checkpoint',
        name: inp.name,
        version: 'v1',
        format: 'bin',
      }));
    const findExistingCasBlobInSpace = jest.fn().mockResolvedValue({
      id: 'blob-unpromoted',
      mimeType: 'application/octet-stream',
      sizeBytes: 128n,
    });
    const ingestionRepo = fromPartial<IngestionRepository>({
      persistUploadedArtifact,
      findExistingCasBlobInSpace,
    });
    const filesPort = fromPartial<IFilesPort>({
      findBlobByHash: jest.fn().mockResolvedValue(null),
      acquireBlob: jest.fn().mockResolvedValue(null),
      attachBlobRef: jest.fn().mockResolvedValue({ created: true, ref: null }),
      completePresignedUpload: jest.fn().mockResolvedValue({
        blobId: 'blob-unpromoted',
        cleanFilename: 'ckpt.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 128n,
        isDeduplicated: false,
        blob: {
          id: 'blob-unpromoted',
          checksumVerified: false,
          contentHashHex: placeholderSha,
        },
      }),
    });

    const completed = await completeIngestedArtifact(
      {
        spaceId: 's-1',
        userId: 'u-1',
        runService: fromPartial<RunService>({}),
        ingestionRepo,
        filesPort,
      },
      {
        mode: 'single',
        storageKey: 'uploads/staging/u-1/x.bin',
        filename: 'ckpt.bin',
        sha256: clientSha,
        kind: 'checkpoint',
      },
    );
    expect(completed.sha256).toBe(clientSha);

    const deduped = await presignIngestedArtifact(
      {
        spaceId: 's-1',
        userId: 'u-1',
        runService: fromPartial<RunService>({}),
        ingestionRepo,
        filesPort,
      },
      {
        filename: 'ckpt.bin',
        sizeBytes: 128,
        sha256: clientSha,
        kind: 'checkpoint',
      },
    );
    expect(deduped).toMatchObject({
      deduplicated: true,
      mode: 'instant_cas',
      artifact: { sha256: clientSha, isDeduplicated: true },
    });
  });
});

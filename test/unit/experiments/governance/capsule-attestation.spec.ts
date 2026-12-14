import { fromPartial } from '@total-typescript/shoehorn';
import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import {
  buildCapsuleArchiveFileMap,
  evaluateAcmCapsuleRubric,
} from '@/modules/experiments/governance/domain/capsule-archive.domain';
import {
  buildCapsuleReadme,
  CapsuleManifestBuilder,
  slugifyCapsuleName,
} from '@/modules/experiments/governance/domain/governance.domain';
import {
  buildCapsuleVerifierScript,
  computeAuditChainHash,
  evaluateCapsuleAttestation,
  verifyAuditHashChain,
} from '@/modules/experiments/governance/domain/rocrate-attestation.domain';
import type { GovernanceRepository } from '@/modules/experiments/governance/governance.repository';
import { GovernanceService } from '@/modules/experiments/governance/governance.service';
import type { RunRepository } from '@/modules/experiments/runs/run.repository';
import { evaluatePageSyncDrift } from '@/modules/experiments/runs/domain/page-drift.domain';

describe('Experiment Reproducibility Capsules, RO-Crate Attestation & Audit Chain', () => {
  describe('GovernanceService Capsule Bundle', () => {
    it('exports capsule bundle with formatted manifestJson and reproducibility README.md', async () => {
      const govRepo = fromPartial<GovernanceRepository>({
        findCapsuleById: jest.fn().mockResolvedValue({
          id: 'cap-1',
          spaceId: 's-1',
          name: 'ICML Camera Ready v1',
          gitCommit: '9f8e7d6',
          baseImage: 'nvcr.io/nvidia/pytorch:24.05-py3',
          pythonVersion: '3.11',
          cudaVersion: '12.4',
          dockerDigest: null,
          manifest: {
            schemaVersion: '1.0',
            run: {
              id: 'run-1',
              name: 'sota_trial',
              hyperparameters: { lr: 0.0003 },
              summaryMetrics: { acc: 0.95 },
            },
            completeness: { score: 100, missing: [] },
            artifacts: [],
          },
        }),
      });
      const service = new GovernanceService(
        govRepo,
        fromPartial<RunRepository>({}),
      );
      const bundle = await service.getCapsuleBundle('s-1', 'cap-1');

      expect(bundle.filenameSlug).toBe('icml-camera-ready-v1');
      expect(bundle.manifestJson).toContain('"schemaVersion": "1.0"');
      expect(bundle.readmeMarkdown).toContain(
        '# Reproducibility Capsule: ICML Camera Ready v1',
      );
      expect(bundle.readmeMarkdown).toContain('git checkout 9f8e7d6');
    });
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

  it('prevents docstring RCE, bash injection, and SHA256SUMS line injection in capsules', () => {
    const hostileName = '""" + __import__("os").system("id") + """';
    const script = buildCapsuleVerifierScript({
      capsuleName: hostileName,
      filenameSlug: 'safe-slug',
    });
    expect(script).toContain('CAPSULE_NAME = ');
    expect(script).toContain('target.is_relative_to(root_resolved)');
    expect(script).not.toContain('""" + __import__');

    const files = buildCapsuleArchiveFileMap({
      capsuleName: 'cap$(whoami)`id`\nrm -rf /',
      filenameSlug: 'cap-slug',
      manifest: {
        schemaVersion: '1.0',
        generatedAt: '2026-12-13T00:00:00Z',
        run: { name: "run'; rm -rf / #" },
        code: { gitCommit: 'deadbeef; ls' },
        environment: { baseImage: 'pytorch:2.5' },
        artifacts: [
          {
            name: 'model\n00000000  /etc/passwd',
            version: '../v1',
            sha256: 'deadbeef00112233\necho pwned',
          },
          {
            name: 'weights',
            version: 'v1',
            sha256: 'deadbeef00112233',
          },
        ],
      },
      readmeMarkdown: '# Test\n',
    });

    const reproduce = files['cap-slug/reproduce.sh'];
    expect(reproduce).not.toContain('git checkout -- deadbeef; ls');
    expect(reproduce).not.toContain('\nrm -rf /\n');

    const sums = files['cap-slug/SHA256SUMS'];
    expect(sums).toBeDefined();
    expect(sums).toContain('deadbeef00112233  artifacts/weights-v1');
    expect(sums).not.toContain('/etc/passwd');
  });

  it('fails attestation when capsule has no claimed numeric metrics', () => {
    const res = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: {},
      observedMetrics: { acc: 0.99 },
      checksumsPassed: true,
      verifiedAtIso: '2026-12-13T00:00:00Z',
    });
    expect(res.status).toBe('failed');
    expect(res.metricsPassed).toBe(false);
    expect(res.comparedKeys).toEqual([]);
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

  it('generates RO-Crate 1.1 JSON-LD, verifier CLI, and tamper-evident audit chains', () => {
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

    // Canonical RFC 8785 serialization guarantees Postgres jsonb key reordering does not break hashes
    const orderedA = computeAuditChainHash({
      ...e1Base,
      details: { alpha: 1, nested: { b: 2, a: 1 }, zeta: 'x' },
    });
    const orderedB = computeAuditChainHash({
      ...e1Base,
      details: { zeta: 'x', nested: { a: 1, b: 2 }, alpha: 1 },
    });
    expect(orderedA).toBe(orderedB);

    const attOrderA = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { acc: 0.94, f1: 0.91 },
      observedMetrics: { f1: 0.91, acc: 0.94 },
      tolerance: 0.01,
      verifiedAtIso: '2026-12-07T00:00:00.000Z',
    });
    const attOrderB = evaluateCapsuleAttestation({
      capsuleId: 'cap-1',
      claimedMetrics: { f1: 0.91, acc: 0.94 },
      observedMetrics: { acc: 0.94, f1: 0.91 },
      tolerance: 0.01,
      verifiedAtIso: '2026-12-07T00:00:00.000Z',
    });
    expect(attOrderA.attestationHash).toBe(attOrderB.attestationHash);
  });
});

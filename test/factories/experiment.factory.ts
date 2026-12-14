export type RunStatusMock = 'running' | 'completed' | 'failed' | 'cancelled';

export interface MockExperiment {
  id: string;
  spaceId: string;
  code: string;
  name: string;
  domain: string;
  hypothesis: string | null;
  conclusionStatus: string;
  conclusionSummary: string | null;
  paperRefId: string | null;
  protocolId: string | null;
  createdById: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockExperimentRun {
  id: string;
  spaceId: string;
  experimentId: string;
  sweepId: string | null;
  protocolId: string | null;
  name: string;
  status: RunStatusMock;
  device: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  durationMs: number | null;
  hyperparameters: Record<string, unknown>;
  summaryMetrics: Record<string, number>;
  systemMetadata: Record<string, unknown>;
  tags: string[];
  isFrozen: boolean;
  isStarred: boolean;
  isBaseline: boolean;
  isSota: boolean;
  createdById: string;
  startedAt: Date;
  finishedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockExperimentCapsule {
  id: string;
  spaceId: string;
  runId: string;
  name: string;
  gitCommit: string | null;
  baseImage: string | null;
  pythonVersion: string | null;
  reproCommand: string | null;
  verificationStatus: string;
  attestationHash: string | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Builds a valid mock Experiment group entity (Object Mother Pattern).
 */
export function buildMockExperiment(
  overrides: Partial<MockExperiment> = {},
): MockExperiment {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-9999-7999-8999-999999999999',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    code: overrides.code ?? 'EXP-1',
    name: overrides.name ?? 'ViT-Base Ablation',
    domain: overrides.domain ?? 'ai-ml',
    hypothesis:
      overrides.hypothesis ?? 'Cosine annealing improves Top-1 accuracy.',
    conclusionStatus: overrides.conclusionStatus ?? 'open',
    conclusionSummary: overrides.conclusionSummary ?? null,
    paperRefId: overrides.paperRefId ?? null,
    protocolId: overrides.protocolId ?? null,
    createdById:
      overrides.createdById ?? '01920b92-1111-7111-8111-111111111111',
    deletedAt: overrides.deletedAt ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

/**
 * Builds a valid mock ExperimentRun entity (Object Mother Pattern).
 */
export function buildMockExperimentRun(
  overrides: Partial<MockExperimentRun> = {},
): MockExperimentRun {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    experimentId:
      overrides.experimentId ?? '01920b92-9999-7999-8999-999999999999',
    sweepId: overrides.sweepId ?? null,
    protocolId: overrides.protocolId ?? null,
    name: overrides.name ?? 'vit-base-seed42',
    status: overrides.status ?? 'completed',
    device: overrides.device ?? 'NVIDIA A100-SXM4-80GB',
    gitBranch: overrides.gitBranch ?? 'main',
    gitCommit: overrides.gitCommit ?? 'deadbeef1234',
    durationMs: overrides.durationMs ?? 120_000,
    hyperparameters: overrides.hyperparameters ?? { lr: 1e-4, seed: 42 },
    summaryMetrics: overrides.summaryMetrics ?? {
      val_acc: 0.912,
      val_loss: 0.241,
    },
    systemMetadata: overrides.systemMetadata ?? {},
    tags: overrides.tags ?? ['baseline'],
    isFrozen: overrides.isFrozen ?? false,
    isStarred: overrides.isStarred ?? false,
    isBaseline: overrides.isBaseline ?? false,
    isSota: overrides.isSota ?? false,
    createdById:
      overrides.createdById ?? '01920b92-1111-7111-8111-111111111111',
    startedAt: overrides.startedAt ?? now,
    finishedAt: overrides.finishedAt ?? now,
    deletedAt: overrides.deletedAt ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

/**
 * Builds a valid mock ExperimentCapsule entity (Object Mother Pattern).
 */
export function buildMockExperimentCapsule(
  overrides: Partial<MockExperimentCapsule> = {},
): MockExperimentCapsule {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-bbbb-7bbb-8bbb-bbbbbbbbbbbb',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    runId: overrides.runId ?? '01920b92-aaaa-7aaa-8aaa-aaaaaaaaaaaa',
    name: overrides.name ?? 'capsule-vit-base-v1',
    gitCommit: overrides.gitCommit ?? 'deadbeef1234',
    baseImage: overrides.baseImage ?? 'pytorch/pytorch:2.5.1-cuda12.4',
    pythonVersion: overrides.pythonVersion ?? '3.12.2',
    reproCommand: overrides.reproCommand ?? 'python train.py --seed 42',
    verificationStatus: overrides.verificationStatus ?? 'verified',
    attestationHash: overrides.attestationHash ?? 'sha256:cafebabe',
    createdById:
      overrides.createdById ?? '01920b92-1111-7111-8111-111111111111',
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

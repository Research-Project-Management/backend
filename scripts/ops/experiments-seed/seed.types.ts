import type {
  ArtifactKind,
  ArtifactRole,
  ArtifactStage,
  MetricDirection,
  Prisma,
  ProjectPriority,
  RunStatus,
  SweepMethod,
  WorkItemPriority,
} from '@prisma/client';
import type {
  AcmDomain,
  ProtocolStep,
  ScalarValue,
} from '../../../src/modules/experiments/core/types/experiments.type';

export type CurveKind =
  | 'exp_decay'
  | 'exp_rise'
  | 'cosine_lr'
  | 'throughput_sat'
  | 'latency_tail'
  | 'oom_spike';

export type LogProfile =
  | 'llm_distributed'
  | 'rag_eval'
  | 'systems_storage'
  | 'clinical_dp'
  | 'cuda_oom'
  | 'nan_divergence';

export interface CurveSpec {
  readonly key: string;
  readonly kind: CurveKind;
  readonly start: number;
  readonly target: number;
  readonly noise: number;
  readonly steps: number;
}

export interface ProtocolBlueprint {
  readonly code: string;
  readonly title: string;
  readonly version: string;
  readonly doi?: string;
  readonly abstract: string;
  readonly steps: readonly ProtocolStep[];
}

export interface ArtifactBlueprint {
  readonly refKey: string;
  readonly kind: ArtifactKind;
  readonly name: string;
  readonly version: string;
  readonly format: string;
  readonly sizeBytes: bigint;
  readonly sha256: string;
  readonly stage: ArtifactStage;
  readonly description: string;
  readonly metadata: Prisma.InputJsonObject;
}

export interface GroupBlueprint {
  readonly code: string;
  readonly name: string;
  readonly domain: AcmDomain;
  readonly hypothesis: string;
  readonly paperTitleQuery?: string;
  readonly protocolCode?: string;
  readonly isTrashed?: boolean;
}

export interface SweepBlueprint {
  readonly refKey: string;
  readonly groupCode: string;
  readonly name: string;
  readonly method: SweepMethod;
  readonly objectiveKey: string;
  readonly objectiveDirection: MetricDirection;
  readonly trialGenerator?: SweepTrialGeneratorSpec;
}

export interface SweepTrialGeneratorSpec {
  readonly count: number;
  readonly namePrefix: string;
  readonly device: string;
  readonly gitBranch: string;
  readonly baseDurationMs: number;
  readonly baseParams: Readonly<Record<string, ScalarValue>>;
  readonly paramGrid: Readonly<Record<string, readonly (number | string)[]>>;
  /** Linear effect of numeric params on objective around baseObjective */
  readonly baseObjective: number;
  readonly paramWeights: Readonly<Record<string, number>>;
  readonly secondaryMetrics: Readonly<
    Record<string, { readonly base: number; readonly slopeOnObjective: number }>
  >;
  readonly curveSteps: number;
  readonly logProfile: LogProfile;
  readonly inputArtifactRefKey?: string;
  readonly startedHoursAgoBase: number;
}

export interface SeedReplicaSpec {
  readonly seed: number;
  readonly jitterPct: number;
  readonly commitSuffix: string;
  readonly isStarred?: boolean;
}

export interface CapsuleBlueprint {
  readonly name: string;
  readonly baseImage?: string;
  readonly dockerDigest?: string;
  readonly pythonVersion?: string;
  readonly cudaVersion?: string;
}

export interface RunBlueprint {
  readonly refKey: string;
  readonly groupCode: string;
  readonly sweepRefKey?: string;
  readonly protocolCode?: string;
  readonly name: string;
  readonly status: RunStatus;
  readonly device: string;
  readonly gitBranch: string;
  readonly gitCommit: string;
  readonly durationMs?: number;
  readonly hyperparameters: Readonly<Record<string, ScalarValue>>;
  readonly summaryMetrics: Readonly<Record<string, number>>;
  readonly notes?: string;
  readonly isStarred?: boolean;
  readonly isBaseline?: boolean;
  readonly isSota?: boolean;
  readonly isTrashed?: boolean;
  readonly startedHoursAgo: number;
  readonly authorSlot?: 'owner' | 'pi' | 'fellow' | 'reviewer';
  readonly seedReplicas?: readonly SeedReplicaSpec[];
  readonly curves: readonly CurveSpec[];
  readonly logProfile: LogProfile;
  readonly artifactLinks?: readonly {
    readonly artifactRefKey: string;
    readonly role: ArtifactRole;
  }[];
  readonly capsule?: CapsuleBlueprint;
  readonly workItemQuery?: string;
}

export interface TokenBlueprint {
  readonly name: string;
  readonly lastUsedMinutesAgo?: number;
  readonly expiresInDays?: number;
  readonly revokedDaysAgo?: number;
}

export interface PaperSeedSpec {
  readonly title: string;
  readonly abstract: string;
  readonly year: number;
  readonly pub: string;
  readonly doi: string;
  readonly key: string;
  readonly authors: readonly string[];
}

export interface WorkItemSeedSpec {
  readonly seq: number;
  readonly stateGroup: 'backlog' | 'unstarted' | 'started' | 'completed';
  readonly priority: WorkItemPriority;
  readonly title: string;
  readonly content: string;
}

export interface NewProjectBlueprint {
  readonly name: string;
  readonly identifier: string;
  readonly institution: string;
  readonly description: string;
  readonly priority: ProjectPriority;
  readonly collectionName: string;
  readonly papers: readonly PaperSeedSpec[];
  readonly workItems: readonly WorkItemSeedSpec[];
}

export interface SpaceSeedPack {
  readonly targetKind: 'existing_project' | 'new_project' | 'personal';
  readonly projectIdentifier?: string;
  readonly label: string;
  readonly newProject?: NewProjectBlueprint;
  readonly protocols: readonly ProtocolBlueprint[];
  readonly artifacts: readonly ArtifactBlueprint[];
  readonly groups: readonly GroupBlueprint[];
  readonly sweeps: readonly SweepBlueprint[];
  readonly runs: readonly RunBlueprint[];
  readonly tokens: readonly TokenBlueprint[];
}

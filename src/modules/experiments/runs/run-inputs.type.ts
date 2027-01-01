import type { RunStatus } from '../core/types/experiments.type';

export interface CreateRunInput {
  spaceId: string;
  userId: string;
  experimentId: string;
  sweepId?: string;
  protocolId?: string;
  name: string;
  captureSource?: 'manual' | 'sdk' | 'system' | 'clone';
  status?: RunStatus;
  device?: string;
  gitRepository?: string;
  gitBranch?: string;
  gitCommit?: string;
  durationMs?: number;
  hyperparameters?: Record<string, unknown>;
  summaryMetrics?: Record<string, unknown>;
  systemMetadata?: Record<string, unknown>;
  tags?: readonly string[];
  gitDiffPatch?: string;
  envLockText?: string;
  cliCommand?: string;
  notes?: string;
  isStarred?: boolean;
  isBaseline?: boolean;
  isSota?: boolean;
  distributedGroup?: string;
  worldSize?: number;
  nodeRank?: number;
  benchmarkName?: string;
}

export interface UpdateRunInput {
  name?: string;
  sweepId?: string | null;
  protocolId?: string | null;
  status?: RunStatus;
  device?: string | null;
  gitRepository?: string | null;
  gitBranch?: string | null;
  gitCommit?: string | null;
  durationMs?: number | null;
  hyperparameters?: Record<string, unknown>;
  summaryMetrics?: Record<string, unknown>;
  systemMetadata?: Record<string, unknown>;
  tags?: readonly string[];
  gitDiffPatch?: string | null;
  envLockText?: string | null;
  cliCommand?: string | null;
  exitReason?: string | null;
  notes?: string | null;
  isStarred?: boolean;
  isBaseline?: boolean;
  isSota?: boolean;
  distributedGroup?: string | null;
  worldSize?: number | null;
  nodeRank?: number | null;
  benchmarkName?: string | null;
}

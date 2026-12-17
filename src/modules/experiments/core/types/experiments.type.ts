// ============================================================================
// Pure Domain Types, Branded IDs, Discriminated Unions & I/O Parsers
// ============================================================================

declare const brandSymbol: unique symbol;
type Brand<T, Name extends string> = T & { readonly [brandSymbol]: Name };

export type SpaceId = Brand<string, 'SpaceId'>;
export type UserId = Brand<string, 'UserId'>;
export type ExperimentId = Brand<string, 'ExperimentId'>;
export type RunId = Brand<string, 'RunId'>;
export type ArtifactId = Brand<string, 'ArtifactId'>;
export type ProtocolId = Brand<string, 'ProtocolId'>;
export type SweepId = Brand<string, 'SweepId'>;
export type CapsuleId = Brand<string, 'CapsuleId'>;

export const asSpaceId = (id: string): SpaceId => id as SpaceId;
export const asUserId = (id: string): UserId => id as UserId;
export const asExperimentId = (id: string): ExperimentId => id as ExperimentId;
export const asRunId = (id: string): RunId => id as RunId;
export const asArtifactId = (id: string): ArtifactId => id as ArtifactId;
export const asProtocolId = (id: string): ProtocolId => id as ProtocolId;
export const asSweepId = (id: string): SweepId => id as SweepId;
export const asCapsuleId = (id: string): CapsuleId => id as CapsuleId;

export const RUN_STATUSES = [
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const ARTIFACT_KINDS = [
  'dataset',
  'checkpoint',
  'notebook',
  'output',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_STAGES = ['staging', 'production', 'archived'] as const;
export type ArtifactStage = (typeof ARTIFACT_STAGES)[number];

export const ARTIFACT_ROLES = ['input', 'output'] as const;

export const EVALUATION_KINDS = [
  'confusion_matrix',
  'pr_curve',
  'roc_curve',
  'calibration',
  'histogram',
  'media_step',
  'eval_samples',
] as const;
export type EvaluationKind = (typeof EVALUATION_KINDS)[number];
export type ArtifactRole = (typeof ARTIFACT_ROLES)[number];

export const SWEEP_METHODS = ['grid', 'random', 'bayesian', 'manual'] as const;
export type SweepMethod = (typeof SWEEP_METHODS)[number];

export const SWEEP_STATUSES = ['active', 'paused', 'completed'] as const;
export type SweepStatus = (typeof SWEEP_STATUSES)[number];

export const CONCLUSION_STATUSES = [
  'open',
  'validated',
  'refuted',
  'inconclusive',
] as const;
export type ConclusionStatus = (typeof CONCLUSION_STATUSES)[number];

export const METRIC_DIRECTIONS = ['maximize', 'minimize'] as const;
export type MetricDirection = (typeof METRIC_DIRECTIONS)[number];

export const ACM_DOMAINS = [
  'ai-ml',
  'systems',
  'networks',
  'databases',
  'security',
  'software-eng',
] as const;
export type AcmDomain = (typeof ACM_DOMAINS)[number];

export type ScalarValue = string | number | boolean | null;
export type ParamMap = Readonly<Record<string, ScalarValue>>;
export type MetricMap = Readonly<Record<string, number>>;

export type RunSortField =
  | 'createdAt'
  | 'updatedAt'
  | 'durationMs'
  | 'name'
  | 'status'
  | `metric:${string}`
  | `param:${string}`;
export type SortDirection = 'asc' | 'desc';

export type KeysetSortField = 'createdAt' | 'updatedAt' | 'durationMs' | 'name';
export type CursorSortDirection = SortDirection;

export interface RunKeysetCursorPayload {
  readonly v: 1;
  readonly mode: 'keyset';
  readonly sortBy: KeysetSortField;
  readonly sortDir: CursorSortDirection;
  readonly sortValue: string | number;
  readonly id: string;
}

export interface RunOffsetCursorPayload {
  readonly v: 1;
  readonly mode: 'offset';
  readonly sortBy: string;
  readonly sortDir: CursorSortDirection;
  readonly offset: number;
}

export type RunCursorPayload = RunKeysetCursorPayload | RunOffsetCursorPayload;

export interface ListRunsQuery {
  spaceId: string;
  experimentId?: string;
  sweepId?: string;
  status?: RunStatus;
  device?: string;
  tag?: string;
  search?: string;
  filterExpr?: string;
  distributedGroup?: string;
  collapseDdp?: boolean;
  benchmarkName?: string;
  isStalled?: boolean;
  onlyStarred?: boolean;
  onlyBaseline?: boolean;
  onlySota?: boolean;
  onlyBenchmarks?: boolean;
  onlyTrashed?: boolean;
  sortBy?: RunSortField;
  sortDir?: SortDirection;
  limit?: number;
  offset?: number;
  cursor?: string;
  decodedCursor?: RunCursorPayload;
}

export interface ListLogsQuery {
  level?: string;
  search?: string;
  afterId?: string;
  afterSeq?: number;
  limit?: number;
}

export type RunLifecycle =
  | { readonly status: 'running'; readonly startedAt: Date }
  | {
      readonly status: 'completed';
      readonly startedAt: Date;
      readonly finishedAt: Date;
      readonly durationMs: number;
    }
  | {
      readonly status: 'failed';
      readonly startedAt: Date;
      readonly finishedAt: Date;
      readonly durationMs: number;
    }
  | {
      readonly status: 'cancelled';
      readonly startedAt: Date;
      readonly finishedAt: Date;
      readonly durationMs: number;
    };

export interface ProtocolStep {
  readonly stepNumber: number;
  readonly title: string;
  readonly duration?: string;
  readonly commandOrAction: string;
  readonly expectedOutput?: string;
  readonly isVerified: boolean;
}

export interface RunSummary {
  readonly id: RunId;
  readonly experimentId: ExperimentId;
  readonly name: string;
  readonly status: RunStatus;
  readonly isBaseline: boolean;
  readonly isSota: boolean;
  readonly hyperparameters: ParamMap;
  readonly summaryMetrics: MetricMap;
}

export function parseParamMap(raw: unknown): ParamMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, ScalarValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      result[key] = value;
    }
  }
  return result;
}

export function parseMetricMap(raw: unknown): MetricMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value;
    }
  }
  return result;
}

export const DEFAULT_HEARTBEAT_STALE_MS = 15 * 60 * 1000;

const BLOCKED_ARTIFACT_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.bash',
  '.php',
  '.phtml',
  '.php3',
  '.php4',
  '.php5',
  '.php7',
  '.jsp',
  '.jspx',
  '.asp',
  '.aspx',
  '.cgi',
  '.pl',
  '.vbs',
  '.html',
  '.htm',
  '.xhtml',
  '.dll',
  '.so',
  '.dylib',
  '.com',
  '.scr',
  '.ps1',
  '.msi',
]);

export function sanitizeArtifactFilename(rawFilename: string): string {
  const normalized = rawFilename.replace(/\\/g, '/').trim();
  const base = normalized.split('/').pop() ?? '';
  let stripped = '';
  for (let i = 0; i < base.length; i += 1) {
    const code = base.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      stripped += base[i];
    }
  }
  const cleaned = stripped
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..'
    ? cleaned.slice(0, 255)
    : 'unnamed-artifact';
}

export function isBlockedArtifactExtension(filename: string): boolean {
  const clean = sanitizeArtifactFilename(filename).toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return false;
  return BLOCKED_ARTIFACT_EXTENSIONS.has(clean.slice(dot));
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function inferArtifactExtension(filename: string): string | null {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return null;
  return filename
    .slice(idx + 1)
    .toLowerCase()
    .slice(0, 32);
}

export function inferArtifactStem(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return filename;
  return filename.slice(0, idx);
}

export function normalizeArtifactSha256(
  raw?: string | null,
): string | undefined {
  const trimmed = raw?.trim().toLowerCase();
  return trimmed && SHA256_HEX_RE.test(trimmed) ? trimmed : undefined;
}

import {
  DEFAULT_HEARTBEAT_STALE_MS,
  type RunLifecycle,
  type RunStatus,
} from '../../core/types/experiments.type';

export { DEFAULT_HEARTBEAT_STALE_MS };

const ALLOWED_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  running: ['running', 'completed', 'failed', 'cancelled'],
  completed: ['completed'],
  failed: ['failed', 'running'],
  cancelled: ['cancelled', 'running'],
} as const satisfies Record<RunStatus, readonly RunStatus[]>;

export function canTransitionRunStatus(
  from: RunStatus,
  to: RunStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function resolveRunLifecycle(params: {
  status: RunStatus;
  startedAt: Date;
  finishedAt?: Date | null;
  durationMs?: number | null;
}): RunLifecycle {
  if (params.status === 'running') {
    return { status: 'running', startedAt: params.startedAt };
  }
  const finishedAt = params.finishedAt ?? new Date();
  const computedMs = Math.max(
    0,
    params.durationMs ?? finishedAt.getTime() - params.startedAt.getTime(),
  );
  return {
    status: params.status,
    startedAt: params.startedAt,
    finishedAt,
    durationMs: computedMs,
  };
}

export function isRunStalled(params: {
  status: RunStatus;
  startedAt: Date;
  lastHeartbeatAt?: Date | null;
  now?: Date;
  timeoutMs?: number;
}): boolean {
  if (params.status !== 'running') return false;
  const nowMs = (params.now ?? new Date()).getTime();
  const referenceMs = (params.lastHeartbeatAt ?? params.startedAt).getTime();
  const timeoutMs = params.timeoutMs ?? DEFAULT_HEARTBEAT_STALE_MS;
  return nowMs - referenceMs > timeoutMs;
}

export function normalizeRunTags(
  raw: readonly string[] | undefined | null,
): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9:_./-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

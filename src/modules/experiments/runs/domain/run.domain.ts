import type {
  RunLifecycle,
  RunStatus,
} from '../../core/types/experiments.type';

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

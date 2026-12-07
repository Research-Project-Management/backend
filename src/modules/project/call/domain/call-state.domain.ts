import type {
  CallLogAttachment,
  CallParticipantProfile,
  DomainCallMode,
  DomainCallStatus,
  DomainCallType,
  DomainConversationType,
} from './call.types';

export const RING_TIMEOUT_MS = 35_000;
export const MAX_HUDDLE_MESH_PARTICIPANTS = 6;
export const DISCONNECT_GRACE_MS = 8_000;

const VALID_TRANSITIONS: Readonly<
  Record<DomainCallStatus, ReadonlyArray<DomainCallStatus>>
> = {
  ringing: ['active', 'ended', 'missed', 'declined', 'busy', 'failed'],
  active: ['ended', 'failed'],
  ended: [],
  missed: [],
  declined: [],
  busy: [],
  failed: [],
};

export function resolveCallMode(
  conversationType: DomainConversationType,
): DomainCallMode {
  return conversationType === 'direct' ? 'direct' : 'huddle';
}

export function canTransitionCallStatus(
  from: DomainCallStatus,
  to: DomainCallStatus,
): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isTerminalCallStatus(status: DomainCallStatus): boolean {
  return (
    status === 'ended' ||
    status === 'missed' ||
    status === 'declined' ||
    status === 'busy' ||
    status === 'failed'
  );
}

export function computeCallDurationSeconds(
  answeredAt: Date | string | null | undefined,
  endedAt: Date,
): number {
  if (!answeredAt) {
    return 0;
  }
  const startMs =
    answeredAt instanceof Date ? answeredAt.getTime() : Date.parse(answeredAt);
  if (!Number.isFinite(startMs)) {
    return 0;
  }
  const diffSeconds = Math.floor((endedAt.getTime() - startMs) / 1000);
  return diffSeconds > 0 ? diffSeconds : 0;
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatCallLogContent(
  callType: DomainCallType,
  status: DomainCallStatus,
  durationSeconds: number,
): string {
  const label = callType === 'video' ? 'Video call' : 'Voice call';
  if (status === 'missed') {
    return `${label} missed`;
  }
  if (status === 'declined') {
    return `${label} declined`;
  }
  if (status === 'busy') {
    return `${label} unanswered (busy)`;
  }
  if (status === 'failed') {
    return `${label} failed`;
  }
  if (durationSeconds > 0) {
    return `${label} • ${formatDurationClock(durationSeconds)}`;
  }
  return `${label} ended`;
}

export function buildCallLogAttachment(
  input: Omit<CallLogAttachment, 'type'>,
): CallLogAttachment {
  return {
    type: 'call',
    ...input,
  };
}

export function upsertCallParticipant(
  list: CallParticipantProfile[],
  profile: CallParticipantProfile,
): CallParticipantProfile[] {
  const idx = list.findIndex((p) => p.userId === profile.userId);
  if (idx === -1) return [...list, profile];
  const next = [...list];
  next[idx] = profile;
  return next;
}

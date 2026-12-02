export const ACTIVITY_ACTIONS = [
  'created',
  'updated',
  'moved',
  'archived',
  'restored',
  'deleted',
  'commented',
] as const;

export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

const ACTION_SET: ReadonlySet<string> = new Set(ACTIVITY_ACTIONS);

const VERB_ALIAS_MAP: Readonly<Record<string, ActivityAction>> = {
  transitioned: 'moved',
  status_changed: 'moved',
  reordered: 'moved',
  unarchived: 'restored',
  removed: 'deleted',
};

export interface ActivityRecordCandidate {
  readonly verb: string;
  readonly field?: string | null;
  readonly oldValue?: string | null;
  readonly newValue?: string | null;
  readonly actorId?: string | null;
  readonly entityId?: string | null;
}

/**
 * Normalizes legacy/free-form verb strings into the canonical ActivityAction union in O(1).
 */
export function normalizeActivityAction(verb: string): ActivityAction {
  const key = verb.trim().toLowerCase();
  if (ACTION_SET.has(key)) {
    return key as ActivityAction;
  }
  return VERB_ALIAS_MAP[key] ?? 'updated';
}

/**
 * Pure O(1) Specification: rejects noisy/no-op events before writing to the append-only log.
 */
export function shouldRecordActivity(event: ActivityRecordCandidate): boolean {
  if (!event.actorId?.trim() || !event.entityId?.trim()) {
    return false;
  }
  const verb = event.verb.trim().toLowerCase();
  if (verb === 'viewed' || verb === 'opened' || verb === 'read') {
    return false;
  }
  if (
    event.field &&
    event.oldValue !== undefined &&
    event.newValue !== undefined &&
    event.oldValue === event.newValue
  ) {
    return false;
  }
  return true;
}

export interface RecentEventCandidate {
  readonly entityType: string;
  readonly entityId: string;
  readonly createdAt: Date;
}

/**
 * Pure O(E) single-pass deduplicator with early exit once `limit` unique targets are found.
 */
export function dedupeRecentEvents<T extends RecentEventCandidate>(
  events: readonly T[],
  limit: number,
): T[] {
  if (limit <= 0 || events.length === 0) return [];
  const seen = new Set<string>();
  const result: T[] = [];

  for (const event of events) {
    const key = `${event.entityType}:${event.entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(event);
    if (result.length >= limit) break;
  }

  return result;
}

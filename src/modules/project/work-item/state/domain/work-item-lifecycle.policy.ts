import type { StateGroup } from '../types/state.types';

export class InvalidWorkItemLifecycleTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidWorkItemLifecycleTransitionError';
  }
}

/**
 * State-group lifecycle for project work items.
 * The state group is the canonical lifecycle signal; the persisted completed
 * flag remains a compatibility projection for existing records.
 */
export const WORK_ITEM_LIFECYCLE_TRANSITIONS: Readonly<
  Record<StateGroup, ReadonlySet<StateGroup>>
> = {
  backlog: new Set([
    'backlog',
    'unstarted',
    'started',
    'completed',
    'cancelled',
  ]),
  unstarted: new Set([
    'backlog',
    'unstarted',
    'started',
    'completed',
    'cancelled',
  ]),
  started: new Set([
    'backlog',
    'unstarted',
    'started',
    'completed',
    'cancelled',
  ]),
  completed: new Set(['unstarted', 'started', 'completed', 'cancelled']),
  cancelled: new Set(['backlog', 'unstarted', 'started', 'cancelled']),
};

export function isWorkItemStateGroup(value: unknown): value is StateGroup {
  return (
    value === 'backlog' ||
    value === 'unstarted' ||
    value === 'started' ||
    value === 'completed' ||
    value === 'cancelled'
  );
}

export function isWorkItemCompletedGroup(value: unknown): boolean {
  return value === 'completed';
}

export function assertWorkItemLifecycleTransition(
  currentGroup: unknown,
  nextGroup: unknown,
): void {
  if (!isWorkItemStateGroup(currentGroup) || !isWorkItemStateGroup(nextGroup)) {
    return;
  }

  if (!WORK_ITEM_LIFECYCLE_TRANSITIONS[currentGroup].has(nextGroup)) {
    throw new InvalidWorkItemLifecycleTransitionError(
      `Invalid work item lifecycle transition: ${currentGroup} -> ${nextGroup}`,
    );
  }
}

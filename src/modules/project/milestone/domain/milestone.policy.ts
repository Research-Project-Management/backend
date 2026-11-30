export type MilestoneStatusValue = 'active' | 'completed' | 'cancelled';

export const MILESTONE_STATUS = {
  active: 'active',
  completed: 'completed',
  cancelled: 'cancelled',
} as const satisfies Record<MilestoneStatusValue, MilestoneStatusValue>;

export class MilestoneDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MilestoneDomainError';
  }
}

/**
 * Transition matrix defining valid Milestone lifecycle transitions (State pattern).
 * Single source of truth for milestone status rules.
 */
const ALLOWED_TRANSITIONS: Readonly<
  Record<MilestoneStatusValue, ReadonlySet<MilestoneStatusValue>>
> = {
  [MILESTONE_STATUS.active]: new Set([
    MILESTONE_STATUS.completed,
    MILESTONE_STATUS.cancelled,
  ]),
  [MILESTONE_STATUS.completed]: new Set([MILESTONE_STATUS.active]),
  [MILESTONE_STATUS.cancelled]: new Set([MILESTONE_STATUS.active]),
};

export class MilestoneStatusPolicy {
  private readonly transitions = ALLOWED_TRANSITIONS;

  canTransition(from: MilestoneStatusValue, to: MilestoneStatusValue): boolean {
    if (from === to) return true;
    return this.transitions[from]?.has(to) ?? false;
  }

  assertTransition(from: MilestoneStatusValue, to: MilestoneStatusValue): void {
    if (!this.canTransition(from, to)) {
      throw new MilestoneDomainError(
        `Cannot transition milestone from "${from}" to "${to}"`,
      );
    }
  }
}

export const milestoneStatusPolicy = new MilestoneStatusPolicy();

import type {
  BreakdownWorkItemRow,
  LabelBreakdownItem,
  MemberAssetContributionRow,
  MemberWorkloadItem,
  PriorityCountItem,
  ProjectAnalyticsBreakdown,
  StateGroup,
  StateGroupCountItem,
  WorkItemPriorityValue,
} from '../types/analytics.types';

const STATE_GROUPS: readonly StateGroup[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
];

const PRIORITIES: readonly WorkItemPriorityValue[] = [
  'urgent',
  'high',
  'medium',
  'low',
  'none',
];

function isStateGroup(value: string): value is StateGroup {
  return (STATE_GROUPS as readonly string[]).includes(value);
}

function isPriority(value: string): value is WorkItemPriorityValue {
  return (PRIORITIES as readonly string[]).includes(value);
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Pure O(W + A + L + M) single-pass breakdown calculator across members
 * (including Pages & Library annotations), states, priorities, and labels.
 */
export function computeProjectBreakdown(
  projectId: string,
  items: readonly BreakdownWorkItemRow[],
  milestoneId: string | null = null,
  now: Date = new Date(),
  memberAssets: readonly MemberAssetContributionRow[] = [],
): ProjectAnalyticsBreakdown {
  const nowMs = now.getTime();

  const stateCounts = new Map<StateGroup, number>();
  for (const g of STATE_GROUPS) stateCounts.set(g, 0);

  const priorityCounts = new Map<WorkItemPriorityValue, number>();
  for (const p of PRIORITIES) priorityCounts.set(p, 0);

  const memberMap = new Map<
    string,
    {
      userId: string;
      name: string;
      avatarUrl: string | null;
      total: number;
      inProgress: number;
      completed: number;
      overdue: number;
      pagesCount: number;
      libraryNotesCount: number;
    }
  >();

  for (const assetRow of memberAssets) {
    memberMap.set(assetRow.userId, {
      userId: assetRow.userId,
      name: assetRow.name,
      avatarUrl: assetRow.avatarUrl,
      total: 0,
      inProgress: 0,
      completed: 0,
      overdue: 0,
      pagesCount: assetRow.pagesCount,
      libraryNotesCount: assetRow.libraryNotesCount,
    });
  }

  const labelMap = new Map<
    string,
    {
      labelId: string;
      name: string;
      color: string;
      total: number;
      completed: number;
    }
  >();

  for (const item of items) {
    const group: StateGroup = isStateGroup(item.stateGroup)
      ? item.stateGroup
      : 'backlog';
    stateCounts.set(group, (stateCounts.get(group) ?? 0) + 1);

    if (group === 'cancelled') continue;

    const prio: WorkItemPriorityValue = isPriority(item.priority)
      ? item.priority
      : 'none';
    priorityCounts.set(prio, (priorityCounts.get(prio) ?? 0) + 1);

    const isCompleted = group === 'completed';
    const isInProgress = group === 'started';
    const isOverdue =
      !isCompleted && item.dueDate !== null && item.dueDate.getTime() < nowMs;

    for (const assignee of item.assignees) {
      let acc = memberMap.get(assignee.userId);
      if (!acc) {
        acc = {
          userId: assignee.userId,
          name: assignee.name,
          avatarUrl: assignee.avatarUrl,
          total: 0,
          inProgress: 0,
          completed: 0,
          overdue: 0,
          pagesCount: 0,
          libraryNotesCount: 0,
        };
        memberMap.set(assignee.userId, acc);
      }
      acc.total += 1;
      if (isInProgress) acc.inProgress += 1;
      if (isCompleted) acc.completed += 1;
      if (isOverdue) acc.overdue += 1;
    }

    for (const lbl of item.labels) {
      let acc = labelMap.get(lbl.labelId);
      if (!acc) {
        acc = {
          labelId: lbl.labelId,
          name: lbl.name,
          color: lbl.color,
          total: 0,
          completed: 0,
        };
        labelMap.set(lbl.labelId, acc);
      }
      acc.total += 1;
      if (isCompleted) acc.completed += 1;
    }
  }

  const totalWithCancelled = items.length;
  const byStateGroup: StateGroupCountItem[] = STATE_GROUPS.map((group) => {
    const count = stateCounts.get(group) ?? 0;
    const percentage =
      totalWithCancelled > 0
        ? roundOneDecimal((count / totalWithCancelled) * 100)
        : 0;
    return { group, count, percentage };
  });

  const byPriority: PriorityCountItem[] = PRIORITIES.map((priority) => ({
    priority,
    count: priorityCounts.get(priority) ?? 0,
  }));

  const byMember: MemberWorkloadItem[] = Array.from(memberMap.values()).sort(
    (a, b) =>
      b.total - a.total ||
      b.pagesCount + b.libraryNotesCount - (a.pagesCount + a.libraryNotesCount),
  );

  const byLabel: LabelBreakdownItem[] = Array.from(labelMap.values()).sort(
    (a, b) => b.total - a.total,
  );

  return {
    projectId,
    milestoneId,
    byMember,
    byStateGroup,
    byPriority,
    byLabel,
  };
}

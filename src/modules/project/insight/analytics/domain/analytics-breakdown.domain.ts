import type {
  BreakdownWorkItemRow,
  LabelBreakdownItem,
  MemberAssetContributionRow,
  MemberWorkloadItem,
  MilestoneMemberCrossTabRow,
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

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

interface MutableMemberAcc {
  userId: string;
  name: string;
  avatarUrl: string | null;
  total: number;
  backlog?: number;
  unstarted?: number;
  inProgress: number;
  completed: number;
  cancelled?: number;
  fractionalCompleted: number;
  highPriorityCompleted: number;
  overdue: number;
  pagesCount: number;
  libraryNotesCount: number;
  libraryItemsCount: number;
  experimentRunsCount: number;
  peerReviewCommentsCount: number;
}

interface MutableMilestoneMemberAcc {
  userId: string;
  name: string;
  total: number;
  completed: number;
  cancelled?: number;
  fractionalCompleted: number;
  inProgress: number;
  overdue: number;
}

interface MutableMilestoneCrossTabAcc {
  milestoneId: string;
  milestoneName: string;
  total: number;
  completed: number;
  cancelled?: number;
  members: Map<string, MutableMilestoneMemberAcc>;
}

/**
 * Pure O(W + A + L + M) single-pass breakdown calculator across members
 * (including Pages, Peer Review Comments, Experiment Runs, and Library assets),
 * states, priorities, labels, and Milestone × Member cross-tabulation.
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

  const memberMap = new Map<string, MutableMemberAcc>();

  for (const assetRow of memberAssets) {
    memberMap.set(assetRow.userId, {
      userId: assetRow.userId,
      name: assetRow.name,
      avatarUrl: assetRow.avatarUrl,
      total: 0,
      inProgress: 0,
      completed: 0,
      fractionalCompleted: 0,
      highPriorityCompleted: 0,
      overdue: 0,
      pagesCount: assetRow.pagesCount,
      libraryNotesCount: assetRow.libraryNotesCount,
      libraryItemsCount: assetRow.libraryItemsCount ?? 0,
      experimentRunsCount: assetRow.experimentRunsCount ?? 0,
      peerReviewCommentsCount: assetRow.peerReviewCommentsCount ?? 0,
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
      cancelled?: number;
    }
  >();

  const milestoneCrossTabMap = new Map<string, MutableMilestoneCrossTabAcc>();

  for (const item of items) {
    const group: StateGroup = isStateGroup(item.stateGroup)
      ? item.stateGroup
      : 'backlog';
    stateCounts.set(group, (stateCounts.get(group) ?? 0) + 1);

    // Cancelled work is excluded from priority/overdue/label health metrics,
    // but it must still be represented in the per-member state table.
    if (group === 'cancelled') {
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
            fractionalCompleted: 0,
            highPriorityCompleted: 0,
            overdue: 0,
            pagesCount: 0,
            libraryNotesCount: 0,
            libraryItemsCount: 0,
            experimentRunsCount: 0,
            peerReviewCommentsCount: 0,
          };
          memberMap.set(assignee.userId, acc);
        }
        acc.total += 1;
        acc.cancelled = (acc.cancelled ?? 0) + 1;
      }
      continue;
    }

    const prio: WorkItemPriorityValue = isPriority(item.priority)
      ? item.priority
      : 'none';
    priorityCounts.set(prio, (priorityCounts.get(prio) ?? 0) + 1);

    const isCompleted = Boolean(item.completed) || group === 'completed';
    const isInProgress = !isCompleted && group === 'started';
    const isHighPriority = prio === 'urgent' || prio === 'high';
    const isOverdue =
      !isCompleted && item.dueDate !== null && item.dueDate.getTime() < nowMs;
    const coAssigneeShare =
      item.assignees.length > 0 ? 1 / item.assignees.length : 0;

    let msAcc: MutableMilestoneCrossTabAcc | undefined;
    if (item.milestoneId) {
      msAcc = milestoneCrossTabMap.get(item.milestoneId);
      if (!msAcc) {
        msAcc = {
          milestoneId: item.milestoneId,
          milestoneName: item.milestoneName ?? item.milestoneId,
          total: 0,
          completed: 0,
          members: new Map<string, MutableMilestoneMemberAcc>(),
        };
        milestoneCrossTabMap.set(item.milestoneId, msAcc);
      }
      msAcc.total += 1;
      if (isCompleted) msAcc.completed += 1;
    }

    for (const assignee of item.assignees) {
      let acc = memberMap.get(assignee.userId);
      if (!acc) {
        const created: MutableMemberAcc = {
          userId: assignee.userId,
          name: assignee.name,
          avatarUrl: assignee.avatarUrl,
          total: 0,
          backlog: 0,
          unstarted: 0,
          inProgress: 0,
          completed: 0,
          cancelled: 0,
          fractionalCompleted: 0,
          highPriorityCompleted: 0,
          overdue: 0,
          pagesCount: 0,
          libraryNotesCount: 0,
          libraryItemsCount: 0,
          experimentRunsCount: 0,
          peerReviewCommentsCount: 0,
        };
        memberMap.set(assignee.userId, created);
        acc = created;
      }
      acc.total += 1;
      if (group === 'backlog') acc.backlog = (acc.backlog ?? 0) + 1;
      if (group === 'unstarted') acc.unstarted = (acc.unstarted ?? 0) + 1;
      if (isInProgress) acc.inProgress += 1;
      if (isCompleted) {
        acc.completed += 1;
        acc.fractionalCompleted += coAssigneeShare;
        if (isHighPriority) acc.highPriorityCompleted += 1;
      }
      if (isOverdue) acc.overdue += 1;

      if (msAcc) {
        let cell = msAcc.members.get(assignee.userId);
        if (!cell) {
          cell = {
            userId: assignee.userId,
            name: assignee.name,
            total: 0,
            completed: 0,
            fractionalCompleted: 0,
            inProgress: 0,
            overdue: 0,
          };
          msAcc.members.set(assignee.userId, cell);
        }
        cell.total += 1;
        if (isInProgress) cell.inProgress += 1;
        if (isCompleted) {
          cell.completed += 1;
          cell.fractionalCompleted += coAssigneeShare;
        }
        if (isOverdue) cell.overdue += 1;
      }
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

  const assetSum = (m: MemberWorkloadItem): number =>
    m.pagesCount +
    m.libraryNotesCount +
    m.libraryItemsCount +
    m.experimentRunsCount +
    m.peerReviewCommentsCount;

  const byMember: MemberWorkloadItem[] = Array.from(memberMap.values())
    .map((m) => ({
      ...m,
      fractionalCompleted: roundTwoDecimals(m.fractionalCompleted),
    }))
    .sort((a, b) => b.total - a.total || assetSum(b) - assetSum(a));

  const byLabel: LabelBreakdownItem[] = Array.from(labelMap.values()).sort(
    (a, b) => b.total - a.total,
  );

  const byMilestoneMember: MilestoneMemberCrossTabRow[] = Array.from(
    milestoneCrossTabMap.values(),
  )
    .map((ms) => ({
      milestoneId: ms.milestoneId,
      milestoneName: ms.milestoneName,
      total: ms.total,
      completed: ms.completed,
      completionRate:
        ms.total > 0 ? roundOneDecimal((ms.completed / ms.total) * 100) : 0,
      members: Array.from(ms.members.values())
        .map((cell) => ({
          ...cell,
          fractionalCompleted: roundTwoDecimals(cell.fractionalCompleted),
        }))
        .sort((a, b) => b.total - a.total || b.completed - a.completed),
    }))
    .sort((a, b) => b.total - a.total);

  return {
    projectId,
    milestoneId,
    byMember,
    byStateGroup,
    byPriority,
    byLabel,
    byMilestoneMember,
  };
}

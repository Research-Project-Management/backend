import type {
  BlockingRelationRow,
  MilestoneHealthStatus,
  MilestoneReadinessItem,
  ProjectAnalyticsSummary,
  ResearchAssetsMetrics,
  SummaryMilestoneRow,
  SummaryWorkItemRow,
} from '../types/analytics.types';

const MS_PER_DAY = 86_400_000;
const STALLED_DAYS = 7;
const MAX_ATTENTION_ITEMS = 5;

interface AttentionCandidate {
  item: SummaryWorkItemRow;
  reason: 'overdue' | 'blocked';
  daysOverdue: number | null;
}

function compareAttentionCandidates(
  a: AttentionCandidate,
  b: AttentionCandidate,
): number {
  const aOver = a.daysOverdue ?? 0;
  const bOver = b.daysOverdue ?? 0;
  if (aOver !== bOver) return bOver - aOver;
  if (a.reason !== b.reason) return a.reason === 'overdue' ? -1 : 1;
  return a.item.title.localeCompare(b.item.title);
}

function insertTopAttention(
  top: AttentionCandidate[],
  candidate: AttentionCandidate,
): void {
  if (
    top.length === MAX_ATTENTION_ITEMS &&
    compareAttentionCandidates(candidate, top[MAX_ATTENTION_ITEMS - 1]) >= 0
  ) {
    return;
  }
  let insertAt = top.length;
  while (
    insertAt > 0 &&
    compareAttentionCandidates(candidate, top[insertAt - 1]) < 0
  ) {
    insertAt -= 1;
  }
  top.splice(insertAt, 0, candidate);
  if (top.length > MAX_ATTENTION_ITEMS) {
    top.pop();
  }
}

const EMPTY_ASSETS: ResearchAssetsMetrics = {
  pagesCount: 0,
  openReviewComments: 0,
  libraryItemsCount: 0,
  annotationsCount: 0,
  experimentRunsCount: 0,
  verifiedCapsulesCount: 0,
};

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function resolveMilestoneHealth(
  status: string,
  total: number,
  completed: number,
  overdue: number,
  daysRemaining: number | null,
): MilestoneHealthStatus {
  if (status === 'completed' || (total > 0 && completed >= total)) {
    return 'completed';
  }
  if (daysRemaining !== null && daysRemaining < 0) {
    return 'overdue';
  }
  if (
    overdue > 0 ||
    (daysRemaining !== null && daysRemaining <= 7 && completed < total)
  ) {
    return 'at_risk';
  }
  return 'on_track';
}

export interface ComputeProjectSummaryContext {
  readonly projectId: string;
  readonly projectName?: string;
  readonly memberCount?: number;
  readonly assets?: ResearchAssetsMetrics;
  readonly now?: Date;
}

/**
 * Pure O(W + M + R) single-pass calculator for Project Health, Milestone Readiness,
 * Research Assets, and top Actionable Blockers/Overdue items.
 */
export function computeProjectSummary(
  projectIdOrCtx: string | ComputeProjectSummaryContext,
  workItems: readonly SummaryWorkItemRow[],
  milestones: readonly SummaryMilestoneRow[],
  relations: readonly BlockingRelationRow[],
  nowOverride?: Date,
): ProjectAnalyticsSummary {
  const ctx: ComputeProjectSummaryContext =
    typeof projectIdOrCtx === 'string'
      ? { projectId: projectIdOrCtx }
      : projectIdOrCtx;
  const now = nowOverride ?? ctx.now ?? new Date();
  const nowMs = now.getTime();
  const stalledCutoffMs = nowMs - STALLED_DAYS * MS_PER_DAY;

  const terminalItemIds = new Set<string>();
  for (const item of workItems) {
    if (
      item.completed ||
      item.stateGroup === 'completed' ||
      item.stateGroup === 'cancelled'
    ) {
      terminalItemIds.add(item.id);
    }
  }

  const blockedItemIds = new Set<string>();
  for (const rel of relations) {
    if (rel.type === 'blocked_by' && !terminalItemIds.has(rel.targetId)) {
      blockedItemIds.add(rel.sourceId);
    } else if (rel.type === 'blocks' && !terminalItemIds.has(rel.sourceId)) {
      blockedItemIds.add(rel.targetId);
    }
  }

  const milestoneStats = new Map<
    string,
    { total: number; completed: number; overdue: number }
  >();
  for (const ms of milestones) {
    milestoneStats.set(ms.id, { total: 0, completed: 0, overdue: 0 });
  }

  let totalItems = 0;
  let completedItems = 0;
  let inProgressItems = 0;
  let unassignedItems = 0;
  let overdueItems = 0;
  let blockedItems = 0;
  let stalledItems = 0;

  const topAttention: AttentionCandidate[] = [];

  for (const item of workItems) {
    if (item.stateGroup === 'cancelled') continue;

    totalItems += 1;
    const isCompleted = item.completed || item.stateGroup === 'completed';
    const isInProgress = !isCompleted && item.stateGroup === 'started';
    const isOverdue =
      !isCompleted && item.dueDate !== null && item.dueDate.getTime() < nowMs;
    const isBlocked = !isCompleted && blockedItemIds.has(item.id);

    if (isCompleted) {
      completedItems += 1;
    } else {
      if (isInProgress) {
        inProgressItems += 1;
        if (item.updatedAt.getTime() < stalledCutoffMs) {
          stalledItems += 1;
        }
      }
      if (!item.hasAssignee) {
        unassignedItems += 1;
      }
      if (isOverdue) {
        overdueItems += 1;
      }
      if (isBlocked) {
        blockedItems += 1;
      }
      if (isOverdue || isBlocked) {
        const daysOverdue =
          isOverdue && item.dueDate
            ? Math.max(
                1,
                Math.ceil((nowMs - item.dueDate.getTime()) / MS_PER_DAY),
              )
            : null;
        insertTopAttention(topAttention, {
          item,
          reason: isOverdue ? 'overdue' : 'blocked',
          daysOverdue,
        });
      }
    }

    if (item.milestoneId) {
      const acc = milestoneStats.get(item.milestoneId);
      if (acc) {
        acc.total += 1;
        if (isCompleted) acc.completed += 1;
        if (isOverdue) acc.overdue += 1;
      }
    }
  }

  const completionRate =
    totalItems > 0 ? roundOneDecimal((completedItems / totalItems) * 100) : 0;

  const milestoneItems: MilestoneReadinessItem[] = [];
  for (const ms of milestones) {
    if (ms.status === 'cancelled') continue;
    const acc = milestoneStats.get(ms.id) ?? {
      total: 0,
      completed: 0,
      overdue: 0,
    };
    const daysRemaining = ms.targetDate
      ? Math.ceil((ms.targetDate.getTime() - nowMs) / MS_PER_DAY)
      : null;
    const msRate =
      acc.total > 0 ? roundOneDecimal((acc.completed / acc.total) * 100) : 0;

    milestoneItems.push({
      id: ms.id,
      title: ms.name,
      targetDate: ms.targetDate
        ? ms.targetDate.toISOString().slice(0, 10)
        : null,
      daysRemaining,
      totalItems: acc.total,
      completedItems: acc.completed,
      overdueItems: acc.overdue,
      completionRate: msRate,
      healthStatus: resolveMilestoneHealth(
        ms.status,
        acc.total,
        acc.completed,
        acc.overdue,
        daysRemaining,
      ),
    });
  }

  return {
    projectId: ctx.projectId,
    projectName: ctx.projectName ?? 'Project',
    memberCount: ctx.memberCount ?? 1,
    generatedAt: now.toISOString(),
    health: {
      totalItems,
      completedItems,
      inProgressItems,
      unassignedItems,
      overdueItems,
      blockedItems,
      stalledItems,
      completionRate,
    },
    assets: ctx.assets ?? EMPTY_ASSETS,
    milestones: milestoneItems,
    attentionItems: topAttention.map(({ item, reason, daysOverdue }) => ({
      id: item.id,
      identifier: item.identifier,
      title: item.title,
      reason,
      dueDate: item.dueDate ? item.dueDate.toISOString().slice(0, 10) : null,
      daysOverdue,
      assigneeName: item.primaryAssigneeName,
    })),
  };
}

/**
 * Your Work Pure Domain Logic
 *
 * Stateless domain classification, state-group resolution, activity feed formatting,
 * and cross-project workload aggregation.
 */

import { isPersonalSpaceAlias } from '@/core';
import { inferStateGroup, type StateGroup } from '@/modules/project/work-item';
import {
  ActivityFeedItem,
  ProjectMinimal,
  ProjectWorkloadBreakdown,
  UserWorkItem,
  YourWorkActivityItem,
} from '../types/your-work.types';

const DUE_SOON_WINDOW_DAYS = 7;

/**
 * Normalizes optional projectId scope, returning undefined when targeting personal space.
 */
export function normalizeYourWorkScopeProjectId(
  rawProjectId: string | undefined,
  userId?: string,
): string | undefined {
  const trimmed = rawProjectId?.trim();
  if (
    !trimmed ||
    isPersonalSpaceAlias(trimmed) ||
    (userId && trimmed.toLowerCase() === userId.trim().toLowerCase())
  ) {
    return undefined;
  }
  return trimmed;
}

export function isUserAssignedToWorkItem(
  item: UserWorkItem,
  userId: string,
): boolean {
  if (item.assigneeId === userId) return true;
  if (Array.isArray(item.assigneeIds) && item.assigneeIds.includes(userId)) {
    return true;
  }
  return false;
}

function isClosedWorkItem(item: UserWorkItem): boolean {
  const group = resolveWorkItemStateGroup(item);
  return item.completed || group === 'completed' || group === 'cancelled';
}

export function splitWorkItemDeadlines(
  items: UserWorkItem[],
  now = new Date(),
): { dueSoon: UserWorkItem[]; overdue: UserWorkItem[] } {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dueSoonEnd = new Date(today);
  dueSoonEnd.setDate(dueSoonEnd.getDate() + DUE_SOON_WINDOW_DAYS);

  const dueSoon: UserWorkItem[] = [];
  const overdue: UserWorkItem[] = [];

  for (const item of items) {
    if (!item.dueDate || isClosedWorkItem(item)) continue;
    const dueDate = new Date(item.dueDate);
    if (Number.isNaN(dueDate.getTime())) continue;
    dueDate.setHours(0, 0, 0, 0);

    if (dueDate < today) overdue.push(item);
    else if (dueDate <= dueSoonEnd) dueSoon.push(item);
  }

  return { dueSoon, overdue };
}

export function resolveWorkItemStateGroup(item: UserWorkItem): StateGroup {
  let colName = item.columnId;
  const states = item.project?.states;
  if (Array.isArray(states)) {
    const matched = (states as Array<Record<string, unknown>>).find(
      (c) => c.id === item.columnId,
    );
    if (matched?.group && typeof matched.group === 'string') {
      return matched.group as StateGroup;
    }
    if (typeof matched?.name === 'string') {
      colName = matched.name;
    }
  }
  return inferStateGroup(item.columnId, colName);
}

export function formatYourWorkActivities(
  items: ActivityFeedItem[],
  userId: string,
): YourWorkActivityItem[] {
  return (items || []).map((activityEvent) => {
    const isYou = activityEvent.actorId === userId;
    return {
      id: activityEvent.id,
      type: `${activityEvent.entityType}_${activityEvent.verb}`,
      actorName: isYou ? 'You' : activityEvent.actor?.name || 'A member',
      actionVerb: activityEvent.verb,
      targetIdentifier: activityEvent.field || null,
      targetTitle: activityEvent.newValue || activityEvent.entityId,
      content: `${isYou ? 'You' : activityEvent.actor?.name || 'Member'} ${activityEvent.verb} ${activityEvent.entityType}`,
      time:
        activityEvent.createdAt instanceof Date &&
        typeof activityEvent.createdAt.toISOString === 'function'
          ? activityEvent.createdAt.toISOString()
          : String(activityEvent.createdAt ?? ''),
      itemId: activityEvent.entityId,
      user: activityEvent.actor
        ? {
            name: activityEvent.actor.name || '',
            avatar: activityEvent.actor.avatar || null,
          }
        : undefined,
      project: activityEvent.spaceId
        ? {
            id: activityEvent.spaceId,
            name: activityEvent.space?.project?.name || 'Personal',
          }
        : undefined,
    };
  });
}

export function aggregateYourWorkBreakdowns(params: {
  assigned: UserWorkItem[];
  created: UserWorkItem[];
  projectList: ProjectMinimal[];
}): {
  stateGroupBreakdown: Record<string, number>;
  priorityBreakdown: Record<string, number>;
  projectBreakdown: ProjectWorkloadBreakdown[];
} {
  const { assigned, created, projectList } = params;

  const stateGroupBreakdown: Record<string, number> = {
    backlog: 0,
    unstarted: 0,
    started: 0,
    completed: 0,
    cancelled: 0,
  };

  const priorityBreakdown: Record<string, number> = {
    urgent: 0,
    high: 0,
    medium: 0,
    low: 0,
    none: 0,
  };

  assigned.forEach((item) => {
    const group = resolveWorkItemStateGroup(item);
    stateGroupBreakdown[group] = (stateGroupBreakdown[group] || 0) + 1;

    const prio = (item.priority || 'none').toLowerCase();
    priorityBreakdown[prio] = (priorityBreakdown[prio] || 0) + 1;
  });

  const projectMap = new Map<
    string,
    {
      id: string;
      name: string;
      identifier: string | null;
      avatar: string | null;
      states?: unknown;
      assigned: UserWorkItem[];
      created: UserWorkItem[];
    }
  >();

  (projectList || []).forEach((p) => {
    projectMap.set(p.id, {
      id: p.id,
      name: p.name,
      identifier: p.identifier,
      avatar: p.avatar,
      states: p.states,
      assigned: [],
      created: [],
    });
  });

  const registerProjectWorkItem = (
    item: UserWorkItem,
    category: 'assigned' | 'created',
  ) => {
    if (!item.spaceId) return;
    if (!projectMap.has(item.spaceId)) {
      projectMap.set(item.spaceId, {
        id: item.spaceId,
        name: item.project?.name || 'Untitled Project',
        identifier: item.project?.identifier || null,
        avatar: item.project?.avatar || null,
        states: item.project?.states,
        assigned: [],
        created: [],
      });
    }
    projectMap.get(item.spaceId)![category].push(item);
  };

  assigned.forEach((t) => registerProjectWorkItem(t, 'assigned'));
  created.forEach((t) => registerProjectWorkItem(t, 'created'));

  const projectBreakdown: ProjectWorkloadBreakdown[] = Array.from(
    projectMap.values(),
  )
    .map((p) => {
      const pAssignedStateGroup: Record<StateGroup, number> = {
        backlog: 0,
        unstarted: 0,
        started: 0,
        completed: 0,
        cancelled: 0,
      };
      p.assigned.forEach((t) => {
        const group = resolveWorkItemStateGroup(t);
        pAssignedStateGroup[group] = (pAssignedStateGroup[group] || 0) + 1;
      });

      const totalActiveOrDone =
        pAssignedStateGroup.completed +
        pAssignedStateGroup.started +
        pAssignedStateGroup.unstarted +
        pAssignedStateGroup.backlog;

      const completionRate =
        totalActiveOrDone > 0
          ? Math.round(
              (pAssignedStateGroup.completed / totalActiveOrDone) * 100,
            )
          : 0;

      const uniqueIds = new Set<string>();
      for (const item of p.assigned) uniqueIds.add(item.id);
      for (const item of p.created) uniqueIds.add(item.id);

      return {
        projectId: p.id,
        projectName: p.name,
        projectIdentifier: p.identifier,
        projectAvatar: p.avatar,
        assignedCount: p.assigned.length,
        createdCount: p.created.length,
        totalCount: uniqueIds.size,
        stateGroupBreakdown: pAssignedStateGroup,
        completionRate,
      };
    })
    .sort(
      (a, b) =>
        b.assignedCount - a.assignedCount || b.totalCount - a.totalCount,
    );

  return {
    stateGroupBreakdown,
    priorityBreakdown,
    projectBreakdown,
  };
}

import { EntityType } from '@prisma/client';
import { RecentItemResponse } from '../dto/activity.dto';
import {
  ActivityActor,
  ActivityEventWithActor,
  WorkItemCommentWithAuthor,
  WorkItemWithProject,
} from '../types/activity.types';

export function formatDuration(ms: number): string {
  if (ms < 0) ms = 0;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    return remainingMinutes > 0
      ? `${hours}h ${remainingMinutes}m`
      : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
}

interface ProjectColumnState {
  id?: string;
  slug?: string;
  title?: string;
  name?: string;
  accentColor?: string;
  color?: string;
  group?: string;
}

export function resolveStateInfo(
  stateId: string | null | undefined,
  states: unknown,
): { id: string; name: string; color: string; group: string } {
  if (!stateId) {
    return { id: '', name: 'None', color: '#94a3b8', group: 'backlog' };
  }

  const columns = Array.isArray(states) ? (states as ProjectColumnState[]) : [];
  const found = columns.find((c) => c.id === stateId || c.slug === stateId);
  if (found) {
    return {
      id: found.id || stateId,
      name: found.title || found.name || stateId,
      color: found.accentColor || found.color || '#3b82f6',
      group: found.group || 'unstarted',
    };
  }

  const lower = stateId.toLowerCase();
  if (lower.includes('backlog')) {
    return { id: stateId, name: 'Backlog', color: '#94a3b8', group: 'backlog' };
  }
  if (lower.includes('todo') || lower.includes('unstarted')) {
    return { id: stateId, name: 'To Do', color: '#64748b', group: 'unstarted' };
  }
  if (lower.includes('progress') || lower.includes('started')) {
    return {
      id: stateId,
      name: 'In Progress',
      color: '#3b82f6',
      group: 'started',
    };
  }
  if (lower.includes('done') || lower.includes('complete')) {
    return {
      id: stateId,
      name: 'Completed',
      color: '#10b981',
      group: 'completed',
    };
  }
  if (lower.includes('cancel')) {
    return {
      id: stateId,
      name: 'Cancelled',
      color: '#ef4444',
      group: 'cancelled',
    };
  }

  return { id: stateId, name: stateId, color: '#3b82f6', group: 'custom' };
}

export function computeWorkItemTransitionsResult(
  workItemId: string,
  workItem: WorkItemWithProject,
  events: ActivityEventWithActor[],
) {
  const states = workItem.project?.states || [];
  const transitionEvents = events.filter(
    (e) =>
      e.field === 'state' ||
      e.field === 'columnId' ||
      e.verb === 'transitioned',
  );

  const transitions: Array<{
    id: string;
    fromState: { id: string; name: string; color: string; group: string };
    toState: { id: string; name: string; color: string; group: string };
    actor?: ActivityActor | null;
    transitionedAt: Date;
    timeInStateMs: number;
    timeInStateFormatted: string;
  }> = [];

  let prevTimestamp = workItem.createdAt.getTime();
  let currentStateId = workItem.columnId;

  for (const evt of transitionEvents) {
    const transitionTime = evt.createdAt.getTime();
    const durationMs = Math.max(0, transitionTime - prevTimestamp);
    transitions.push({
      id: evt.id,
      fromState: resolveStateInfo(evt.oldValue, states),
      toState: resolveStateInfo(evt.newValue, states),
      actor: evt.actor,
      transitionedAt: evt.createdAt,
      timeInStateMs: durationMs,
      timeInStateFormatted: formatDuration(durationMs),
    });
    prevTimestamp = transitionTime;
    if (evt.newValue) {
      currentStateId = evt.newValue;
    }
  }

  const now = Date.now();
  const currentDurationMs = Math.max(0, now - prevTimestamp);
  const currentState = resolveStateInfo(currentStateId, states);
  const totalCycleTimeMs = workItem.completed
    ? Math.max(0, workItem.updatedAt.getTime() - workItem.createdAt.getTime())
    : Math.max(0, now - workItem.createdAt.getTime());

  return {
    workItemId,
    currentState,
    currentDurationMs,
    currentDurationFormatted: formatDuration(currentDurationMs),
    totalCycleTimeMs,
    totalCycleTimeFormatted: formatDuration(totalCycleTimeMs),
    completed: workItem.completed,
    transitions,
  };
}

export function buildAllTabUnifiedWorkItemFeed(params: {
  comments: WorkItemCommentWithAuthor[];
  activities: ActivityEventWithActor[];
  workItem: WorkItemWithProject | null;
  sort: 'asc' | 'desc';
  page: number;
  limit: number;
}) {
  const { comments, activities, workItem, sort, page, limit } = params;
  const states = workItem?.project?.states || [];

  const unifiedItems: Array<{
    id: string;
    type: 'comment' | 'activity' | 'transition' | 'history';
    timestamp: Date;
    actor: ActivityActor | null;
    comment?: unknown;
    activity?: unknown;
    transition?: unknown;
    history?: unknown;
  }> = [];

  for (const c of comments) {
    unifiedItems.push({
      id: c.id,
      type: 'comment',
      timestamp: c.createdAt,
      actor: c.author,
      comment: {
        id: c.id,
        content: c.content,
        isEdited: c.isEdited,
        reactions: c.reactions,
        replies: c.replies,
        attachments: c.attachments || [],
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      },
    });
  }

  for (const a of activities) {
    if (
      a.field === 'state' ||
      a.field === 'columnId' ||
      a.verb === 'transitioned'
    ) {
      unifiedItems.push({
        id: a.id,
        type: 'transition',
        timestamp: a.createdAt,
        actor: a.actor,
        transition: {
          id: a.id,
          fromState: resolveStateInfo(a.oldValue, states),
          toState: resolveStateInfo(a.newValue, states),
          transitionedAt: a.createdAt,
        },
      });
    } else if (
      a.field === 'title' ||
      a.field === 'description' ||
      a.field === 'content'
    ) {
      unifiedItems.push({
        id: a.id,
        type: 'history',
        timestamp: a.createdAt,
        actor: a.actor,
        history: {
          id: a.id,
          field: a.field === 'content' ? 'description' : a.field,
          oldValue: a.oldValue,
          newValue: a.newValue,
          createdAt: a.createdAt,
        },
      });
    } else {
      unifiedItems.push({
        id: a.id,
        type: 'activity',
        timestamp: a.createdAt,
        actor: a.actor,
        activity: {
          id: a.id,
          verb: a.verb,
          field: a.field,
          oldValue: a.oldValue,
          newValue: a.newValue,
          createdAt: a.createdAt,
        },
      });
    }
  }

  unifiedItems.sort((a, b) => {
    const diff = a.timestamp.getTime() - b.timestamp.getTime();
    return sort === 'desc' ? -diff : diff;
  });

  const offset = (page - 1) * limit;
  const pagedFeed = unifiedItems.slice(offset, offset + limit);

  return {
    tab: 'all',
    total: unifiedItems.length,
    feed: pagedFeed,
    activities: activities.map((item) => ({
      id: item.id,
      entityType: item.entityType,
      entityId: item.entityId,
      verb: item.verb,
      field: item.field,
      oldValue: item.oldValue,
      newValue: item.newValue,
      actor: item.actor,
      createdAt: item.createdAt,
    })),
    comments,
  };
}

export interface RecentTargetRef {
  entityType: EntityType;
  entityId: string;
  lastInteractedAt: Date;
  spaceId?: string | null;
}

export function collectRecentTargets(
  recentEvents: Array<{
    entityType: EntityType;
    entityId: string;
    createdAt: Date;
    spaceId?: string | null;
  }>,
  spaceId: string | undefined,
  limit: number,
): RecentTargetRef[] {
  const seen = new Set<string>();
  const uniqueTargets: RecentTargetRef[] = [];

  for (const evt of recentEvents) {
    if (spaceId && evt.spaceId !== spaceId) continue;
    const key = `${evt.entityType}:${evt.entityId}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueTargets.push({
        entityType: evt.entityType,
        entityId: evt.entityId,
        lastInteractedAt: evt.createdAt,
        spaceId: evt.spaceId,
      });
      if (uniqueTargets.length >= limit) break;
    }
  }
  return uniqueTargets;
}

export function mapRecentTargetsToResponses(
  uniqueTargets: RecentTargetRef[],
  titleMap: Map<string, string>,
  projectMap: Map<
    string,
    { id: string; spaceId: string; name: string; identifier: string | null }
  >,
): RecentItemResponse[] {
  return uniqueTargets.map((target) => {
    const rawType = target.entityType as string;
    const normalizedType = rawType === 'work_item' ? 'work-item' : rawType;
    const title =
      titleMap.get(`${target.entityType}:${target.entityId}`) ||
      `Untitled ${target.entityType}`;
    const prj = target.spaceId
      ? projectMap.get(target.spaceId)
      : target.entityType === 'project'
        ? projectMap.get(target.entityId)
        : null;

    return {
      id: `${target.entityType}-${target.entityId}`,
      type: normalizedType,
      entityType: target.entityType,
      entityId: target.entityId,
      title,
      spaceId: target.spaceId,
      project: prj
        ? {
            id: prj.id,
            spaceId: prj.spaceId,
            name: prj.name,
            identifier: prj.identifier,
          }
        : null,
      lastInteractedAt: target.lastInteractedAt,
      updatedAt: target.lastInteractedAt,
    };
  });
}

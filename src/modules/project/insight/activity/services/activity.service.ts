import {
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ActivityRepository } from '../repositories/activity.repository';
import { shouldRecordActivity } from '../domain/activity.policy';
import { DomainActivityEvent } from '../events/activity.events';
import { EntityType } from '@prisma/client';
import { RecentItemResponse } from '../dto/activity.dto';
import { RedisCacheService } from '@/core';
import { ACTIVITY_REDIS_KEYS } from '../constants/redis-keys.constant';
import { ActivityEventWithActor } from '../types/activity.types';
import {
  buildAllTabUnifiedWorkItemFeed,
  collectRecentTargets,
  computeWorkItemTransitionsResult,
  mapRecentTargetsToResponses,
} from '../helpers/activity-feed.helper';

export interface FeedResult {
  items: ActivityEventWithActor[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);

  constructor(
    private readonly activityRepo: ActivityRepository,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async recordEvent(event: DomainActivityEvent) {
    if (!shouldRecordActivity(event)) {
      return null;
    }
    try {
      const record = await this.activityRepo.create(event);
      await this.invalidateFeedCache(event);
      return record;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to record activity event: ${message}`);
      return null;
    }
  }

  async invalidateFeedCache(event: DomainActivityEvent) {
    if (!this.cache) return;
    try {
      const deletions: Promise<unknown>[] = [
        this.cache.del(
          ACTIVITY_REDIS_KEYS.entityFeed(event.entityType, event.entityId),
        ),
      ];
      const spaceId = event.spaceId || event.projectId;
      if (spaceId) {
        deletions.push(
          this.cache.del(ACTIVITY_REDIS_KEYS.projectFeed(spaceId)),
        );
      }
      if (event.actorId) {
        deletions.push(
          this.cache.del(ACTIVITY_REDIS_KEYS.userRecent(event.actorId)),
          this.cache.del(ACTIVITY_REDIS_KEYS.userFeed(event.actorId)),
        );
      }
      await Promise.all(deletions);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to invalidate activity cache: ${message}`);
    }
  }

  async getProjectFeed(
    projectId: string,
    options?: {
      entityType?: EntityType;
      entityTypes?: EntityType[];
      actorId?: string;
      actorIds?: string[];
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const page = Math.max(1, options?.page ?? 1);
    const limit = Math.min(100, Math.max(1, options?.limit ?? 25));
    const offset = (page - 1) * limit;

    const isDefaultQuery =
      page === 1 &&
      limit === 25 &&
      !options?.entityType &&
      !options?.entityTypes?.length &&
      !options?.actorId &&
      !options?.actorIds?.length &&
      !options?.from &&
      !options?.to;
    const cacheKey = ACTIVITY_REDIS_KEYS.projectFeed(projectId);

    if (this.cache && isDefaultQuery) {
      const cached = await this.cache.get<FeedResult>(cacheKey);
      if (cached) return cached;
    }

    const { items, total } = await this.activityRepo.findProjectFeed(
      projectId,
      {
        entityType: options?.entityType,
        entityTypes: options?.entityTypes,
        actorId: options?.actorId,
        actorIds: options?.actorIds,
        from: options?.from,
        to: options?.to,
        limit,
        offset,
      },
    );

    const result = {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };

    if (this.cache && isDefaultQuery) {
      await this.cache.set(cacheKey, result, 300);
    }

    return result;
  }

  async getEntityHistory(
    entityType: EntityType,
    entityId: string,
    limit = 20,
    userId?: string,
  ): Promise<ActivityEventWithActor[]> {
    const safeLimit = Math.min(50, Math.max(1, limit));
    const events = await this.activityRepo.findEntityFeed(
      entityType,
      entityId,
      safeLimit,
    );
    if (!userId || events.length === 0) return events;
    const spaceIds = Array.from(
      new Set(
        events
          .map((e) => e.spaceId)
          .filter((sid): sid is string => Boolean(sid)),
      ),
    );
    if (spaceIds.length === 0) {
      return events.filter((e) => !e.actorId || e.actorId === userId);
    }
    const allowedProjectIds =
      await this.activityRepo.findUserProjectIds(userId);
    const allowedSet = new Set(allowedProjectIds);
    return events.filter(
      (e) =>
        (e.spaceId && (allowedSet.has(e.spaceId) || e.spaceId === userId)) ||
        (!e.spaceId && e.actorId === userId),
    );
  }

  async getUserFeed(
    userId: string,
    options?: {
      projectId?: string;
      entityType?: EntityType;
      page?: number;
      limit?: number;
    },
  ) {
    if (options?.projectId) {
      return this.getProjectFeed(options.projectId, options);
    }

    const page = Math.max(1, options?.page ?? 1);
    const limit = Math.min(100, Math.max(1, options?.limit ?? 25));
    const offset = (page - 1) * limit;

    const isDefaultQuery = page === 1 && limit === 25 && !options?.entityType;
    const cacheKey = ACTIVITY_REDIS_KEYS.userFeed(userId);

    if (this.cache && isDefaultQuery) {
      const cached = await this.cache.get<FeedResult>(cacheKey);
      if (cached) return cached;
    }

    const { items, total } = await this.activityRepo.findUserFeed(userId, {
      projectId: options?.projectId,
      entityType: options?.entityType,
      limit,
      offset,
    });

    const result = {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };

    if (this.cache && isDefaultQuery) {
      await this.cache.set(cacheKey, result, 300);
    }

    return result;
  }

  async getActivityFeed(options?: {
    projectId?: string;
    entityType?: EntityType;
    page?: number;
    limit?: number;
    actorId?: string;
    userId?: string;
  }) {
    if (options?.projectId) {
      return this.getProjectFeed(options.projectId, options);
    }

    const targetUserId = options?.userId || options?.actorId || '';
    if (targetUserId) {
      return this.getUserFeed(targetUserId, options);
    }

    return {
      items: [],
      total: 0,
      page: options?.page || 1,
      limit: options?.limit || 50,
      totalPages: 0,
    };
  }

  async getEntityActivity(
    entityType: EntityType,
    entityId: string,
    limit = 50,
  ) {
    const cacheKey = ACTIVITY_REDIS_KEYS.entityFeed(entityType, entityId);

    if (this.cache && limit === 50) {
      const cached = await this.cache.get<{ activities: unknown[] }>(cacheKey);
      if (cached) return cached;
    }

    const items = await this.activityRepo.findEntityFeed(
      entityType,
      entityId,
      limit,
    );

    const result = {
      activities: items.map((item) => {
        const mappedUser = item.actor
          ? {
              id: item.actor.id,
              name: item.actor.name ?? item.actor.profile?.name ?? 'User',
              email: item.actor.email ?? '',
              avatar: item.actor.avatar ?? item.actor.profile?.avatar ?? null,
            }
          : undefined;
        return {
          id: item.id,
          entityType: item.entityType,
          entityId: item.entityId,
          verb: item.verb,
          action: item.verb,
          field: item.field,
          oldValue: item.oldValue,
          newValue: item.newValue,
          actorId: item.actorId,
          author: mappedUser,
          user: mappedUser,
          createdAt: item.createdAt,
        };
      }),
    };

    if (this.cache && limit === 50) {
      await this.cache.set(cacheKey, result, 1800);
    }

    return result;
  }

  async getWorkItemActivity(workItemId: string, limit = 50) {
    return this.getEntityActivity(EntityType.work_item, workItemId, limit);
  }

  async getWorkItemTransitions(workItemId: string) {
    const workItem =
      await this.activityRepo.findWorkItemWithProject(workItemId);
    if (!workItem) {
      throw new NotFoundException(`Work item '${workItemId}' not found`);
    }

    const events = await this.activityRepo.findWorkItemActivityEvents(
      workItemId,
      'asc',
    );
    return computeWorkItemTransitionsResult(workItemId, workItem, events);
  }

  async getWorkItemHistory(
    workItemId: string,
    options?: { sort?: 'asc' | 'desc' },
  ) {
    const sort = options?.sort || 'desc';
    const events = await this.activityRepo.findWorkItemActivityEvents(
      workItemId,
      sort,
    );

    const historyEvents = events.filter(
      (e) =>
        e.field === 'title' ||
        e.field === 'description' ||
        e.field === 'content',
    );

    return {
      workItemId,
      histories: historyEvents.map((evt) => ({
        id: evt.id,
        field: evt.field === 'content' ? 'description' : evt.field,
        oldValue: evt.oldValue,
        newValue: evt.newValue,
        actor: evt.actor,
        createdAt: evt.createdAt,
      })),
    };
  }

  async getWorkItemUnifiedFeed(
    workItemId: string,
    options?: {
      tab?: string;
      sort?: 'asc' | 'desc';
      page?: number;
      limit?: number;
    },
  ) {
    const tab = (options?.tab || 'all').toLowerCase();
    const sort = options?.sort === 'desc' ? 'desc' : 'asc';
    const page = Math.max(1, options?.page ?? 1);
    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));

    if (tab === 'transition' || tab === 'transitions') {
      const data = await this.getWorkItemTransitions(workItemId);
      return { tab: 'transition', ...data };
    }

    if (tab === 'history') {
      const data = await this.getWorkItemHistory(workItemId, { sort });
      return { tab: 'history', ...data };
    }

    if (tab === 'comments') {
      const comments = await this.activityRepo.findWorkItemComments(
        workItemId,
        sort,
      );
      const feed = comments.map((c) => ({
        id: c.id,
        type: 'comment' as const,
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
      }));
      return {
        tab: 'comments',
        total: feed.length,
        feed: feed.slice((page - 1) * limit, page * limit),
        comments,
      };
    }

    if (tab === 'activity') {
      const activities = await this.activityRepo.findWorkItemActivityEvents(
        workItemId,
        sort,
      );
      const propActivities = activities.filter((e) => e.field !== 'comment');
      const feed = propActivities.map((a) => ({
        id: a.id,
        type: 'activity' as const,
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
      }));
      return {
        tab: 'activity',
        total: feed.length,
        feed: feed.slice((page - 1) * limit, page * limit),
        activities: propActivities,
      };
    }

    const [comments, activities, workItem] = await Promise.all([
      this.activityRepo.findWorkItemComments(workItemId, 'asc'),
      this.activityRepo.findWorkItemActivityEvents(workItemId, 'asc'),
      this.activityRepo.findWorkItemWithProject(workItemId),
    ]);

    return buildAllTabUnifiedWorkItemFeed({
      comments,
      activities,
      workItem,
      sort,
      page,
      limit,
    });
  }

  async getRecentItems(
    projectId: string | undefined,
    userId: string,
    limit = 10,
  ): Promise<RecentItemResponse[]> {
    if (projectId && typeof this.activityRepo.hasProjectAccess === 'function') {
      const allowed = await this.activityRepo.hasProjectAccess(
        projectId,
        userId,
      );
      if (!allowed) {
        throw new ForbiddenException('You do not have access to this project');
      }
    }

    const cacheKey = ACTIVITY_REDIS_KEYS.userRecent(userId);

    if (this.cache && limit === 10 && !projectId) {
      const cached = await this.cache.get<RecentItemResponse[]>(cacheKey);
      if (cached) return cached;
    }

    const recentEvents = await this.activityRepo.findRecentByActor(userId, 50);
    const uniqueTargets = collectRecentTargets(recentEvents, projectId, limit);

    let items: RecentItemResponse[];
    if (uniqueTargets.length === 0) {
      items = [];
    } else {
      const workItemIds = uniqueTargets
        .filter(
          (t) =>
            (t.entityType as string) === 'work_item' ||
            (t.entityType as string) === 'item',
        )
        .map((t) => t.entityId);
      const paperIds = uniqueTargets
        .filter((t) => t.entityType === 'paper')
        .map((t) => t.entityId);
      const pageIds = uniqueTargets
        .filter((t) => t.entityType === 'page')
        .map((t) => t.entityId);
      const fileIds = uniqueTargets
        .filter((t) => t.entityType === 'file')
        .map((t) => t.entityId);
      const experimentIds = uniqueTargets
        .filter((t) => t.entityType === 'experiment')
        .map((t) => t.entityId);
      const allProjectIds = Array.from(
        new Set([
          ...uniqueTargets
            .filter((t) => t.entityType === 'project')
            .map((t) => t.entityId),
          ...uniqueTargets
            .map((t) => t.spaceId)
            .filter((sid): sid is string => Boolean(sid)),
        ]),
      );

      const { titleMap, projectMap } =
        await this.activityRepo.findEntitiesTitleMap(
          workItemIds,
          paperIds,
          pageIds,
          fileIds,
          allProjectIds,
          experimentIds,
        );
      items = mapRecentTargetsToResponses(uniqueTargets, titleMap, projectMap);
    }

    if (this.cache && limit === 10 && !projectId) {
      await this.cache.set(cacheKey, items, 600);
    }

    return items;
  }
}

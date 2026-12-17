import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { YourWorkRepository } from './your-work.repository';
import { ActivityService } from '@/modules/project/insight/activity/services/activity.service';
import { YourWorkSummaryDto } from './dto/your-work.dto';
import { YOUR_WORK_REDIS_KEYS } from './constants/redis-keys.constant';
import {
  aggregateYourWorkBreakdowns,
  formatYourWorkActivities,
  isUserAssignedToWorkItem,
  normalizeYourWorkScopeProjectId,
  splitWorkItemDeadlines,
} from './domain/your-work.domain';

@Injectable()
export class YourWorkService {
  /** Single-flight coalescer preventing duplicate 5-query bursts per user */
  private readonly inflight = new Map<string, Promise<YourWorkSummaryDto>>();

  constructor(
    private readonly yourWorkRepo: YourWorkRepository,
    private readonly activityService: ActivityService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  /**
   * Your Workload & Activity Aggregator (Redis TTL 15s + Single-Flight)
   */
  async getYourWork(
    rawProjectId: string | undefined,
    userId: string,
  ): Promise<YourWorkSummaryDto> {
    const projectId = normalizeYourWorkScopeProjectId(rawProjectId, userId);

    if (projectId) {
      const accessCheck = await this.yourWorkRepo.checkProjectAccess(
        projectId,
        userId,
      );
      if (!accessCheck.exists) {
        throw new NotFoundException(
          `Project with ID "${projectId}" was not found`,
        );
      }
      if (!accessCheck.hasAccess) {
        throw new ForbiddenException(
          'You do not have permission to access this project workload',
        );
      }
    }

    const cacheKey = YOUR_WORK_REDIS_KEYS.summary(userId, projectId);
    if (this.cache) {
      let cached: YourWorkSummaryDto | null | undefined;
      try {
        cached = await this.cache.get<YourWorkSummaryDto>(cacheKey);
      } catch (_err) {
        // Fallback to DB on cache read error
      }
      if (cached) return cached;
    }

    const existingFlight = this.inflight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const loadPromise = (async (): Promise<YourWorkSummaryDto> => {
      const [workItems, activityFeed, recentItems, userProfile, projectList] =
        await Promise.all([
          this.yourWorkRepo.findUserWorkItems(projectId, userId),
          projectId
            ? this.activityService.getProjectFeed(projectId, { limit: 100 })
            : this.activityService.getUserFeed(userId, { limit: 100 }),
          this.activityService.getRecentItems(projectId, userId, 50),
          this.yourWorkRepo.findUserProfile(userId),
          this.yourWorkRepo.findUserProjects(projectId, userId),
        ]);

      const assigned = workItems.filter((item) =>
        isUserAssignedToWorkItem(item, userId),
      );
      const created = workItems.filter((item) => item.authorId === userId);
      const activeWorkItemIds = new Set(workItems.map((item) => item.id));
      const { dueSoon, overdue } = splitWorkItemDeadlines(workItems);

      const formattedActivities = formatYourWorkActivities(
        activityFeed.items.filter(
          (activity) =>
            activity.entityType === 'work_item' &&
            activeWorkItemIds.has(activity.entityId),
        ),
        userId,
      );
      const recent = recentItems
        .filter(
          (item) =>
            activeWorkItemIds.has(item.entityId) &&
            (item.entityType === 'work_item' || item.type === 'work-item'),
        )
        .slice(0, 10);

      const { stateGroupBreakdown, priorityBreakdown, projectBreakdown } =
        aggregateYourWorkBreakdowns({
          assigned,
          created,
          projectList: projectList || [],
        });

      const isEmpty =
        assigned.length === 0 &&
        created.length === 0 &&
        formattedActivities.length === 0;

      const summary: YourWorkSummaryDto = {
        projectId,
        userId,
        assigned,
        created,
        dueSoon,
        overdue,
        activity: formattedActivities,
        recent,
        stateGroupBreakdown,
        priorityBreakdown,
        projectBreakdown,
        userData: userProfile
          ? {
              ...userProfile,
              createdAt:
                userProfile.createdAt instanceof Date
                  ? userProfile.createdAt.toISOString()
                  : String(userProfile.createdAt),
            }
          : undefined,
        isEmpty,
        success: true,
      };

      if (this.cache) {
        try {
          await this.cache.set(
            cacheKey,
            summary,
            YOUR_WORK_REDIS_KEYS.ttlSeconds,
          );
        } catch (_err) {
          // Best-effort cache write
        }
      }

      return summary;
    })().finally(() => {
      this.inflight.delete(cacheKey);
    });

    this.inflight.set(cacheKey, loadPromise);
    return loadPromise;
  }
}

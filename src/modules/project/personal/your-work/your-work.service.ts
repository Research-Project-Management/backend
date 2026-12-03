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
import {
  ActivityFeedItem,
  PersonalMilestonesResponse,
  PersonalWorkItemsResponse,
} from './types/your-work.types';
import {
  aggregateYourWorkBreakdowns,
  formatYourWorkActivities,
  isUserAssignedToWorkItem,
  normalizeYourWorkScopeProjectId,
} from './domain/your-work.domain';

const YOUR_WORK_CACHE_TTL_SECONDS = 15;
const yourWorkCacheKey = (userId: string, projectId?: string) =>
  `flux:personal:your-work:v1:${userId}:${projectId || 'all'}`;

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

    const cacheKey = yourWorkCacheKey(userId, projectId);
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
            ? this.activityService.getProjectFeed(projectId, { limit: 20 })
            : this.activityService.getUserFeed(userId, { limit: 20 }),
          this.activityService.getRecentItems(projectId, userId, 10),
          this.yourWorkRepo.findUserProfile(userId),
          this.yourWorkRepo.findUserProjects(projectId, userId),
        ]);

      const assigned = workItems.filter((item) =>
        isUserAssignedToWorkItem(item, userId),
      );
      const created = workItems.filter((item) => item.authorId === userId);

      const formattedActivities = formatYourWorkActivities(
        activityFeed.items as ActivityFeedItem[],
        userId,
      );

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
        activity: formattedActivities,
        recent: recentItems,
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
          await this.cache.set(cacheKey, summary, YOUR_WORK_CACHE_TTL_SECONDS);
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

  /**
   * Cross-project Work Items aggregator for Personal Space (/work-items).
   * Strictly scoped to projects where the user is an active member.
   */
  async getPersonalWorkItems(
    rawProjectId: string | undefined,
    userId: string,
  ): Promise<PersonalWorkItemsResponse> {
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
          'You do not have permission to access this project work items',
        );
      }
    }

    const [workItems, projects] = await Promise.all([
      this.yourWorkRepo.findCrossProjectWorkItems(projectId, userId),
      this.yourWorkRepo.findMemberProjectsWithRole(undefined, userId),
    ]);

    return { workItems, projects };
  }

  /**
   * Cross-project Milestones aggregator for Personal Space (/milestones).
   * Strictly scoped to projects where the user is an active member.
   */
  async getPersonalMilestones(
    rawProjectId: string | undefined,
    userId: string,
  ): Promise<PersonalMilestonesResponse> {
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
          'You do not have permission to access this project milestones',
        );
      }
    }

    const [milestones, projects] = await Promise.all([
      this.yourWorkRepo.findCrossProjectMilestones(projectId, userId),
      this.yourWorkRepo.findMemberProjectsWithRole(undefined, userId),
    ]);

    return { milestones, projects };
  }
}

import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EntityType } from '@prisma/client';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { RedisCacheService } from '@/core';
import { CACHE_KEYS } from '../core/constants/cache.constant';
import { CoreRepository } from '../core/core.repository';
import { ArchiveRepository } from './archive.repository';
import {
  BulkArchiveProjectItemsDto,
  BulkArchiveWorkItemsDto,
  BulkDeleteProjectArchivesDto,
  BulkRestoreProjectArchivesDto,
  QueryProjectArchivesDto,
} from './dto/archive.dto';
import {
  ArchiveCounts,
  ArchiveMutationOutcome,
  EnrichedProject,
  ProjectScopedArchivesResult,
  ProjectWithMembers,
} from './types/archive.types';
import {
  assertProjectArchiveTransition,
  enrichArchivedProjectsForUser,
} from './domain/archive.domain';
import {
  ArchiveStrategyRegistry,
  clampArchiveLimit,
} from './strategies/archive-entity.strategy';

const ARCHIVE_COUNTS_TTL_SECONDS = 20;
const archiveCountsCacheKey = (canonicalProjectId: string) =>
  `project:archives:counts:${canonicalProjectId}`;

@Injectable()
export class ArchiveService {
  /** Single-flight coalescer preventing COUNT(*) cache stampede under 500-1000 concurrent users */
  private readonly inflightCountLoads = new Map<
    string,
    Promise<ArchiveCounts>
  >();

  constructor(
    private readonly archiveRepo: ArchiveRepository,
    private readonly coreRepo: CoreRepository,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly strategies?: ArchiveStrategyRegistry,
  ) {}

  private async invalidateProjectCache(
    projectId: string,
    affectedUserIds: string[] = [],
    workItemIds: readonly string[] = [],
  ): Promise<void> {
    if (!this.cache) return;
    const keys = [
      CACHE_KEYS.detail(projectId),
      CACHE_KEYS.overview(projectId),
      archiveCountsCacheKey(projectId),
      `flux:wi:work-items:${projectId}`,
      `flux:analytics:proj:${projectId}:insights`,
      `flux:analytics:proj:${projectId}:overview`,
      ...affectedUserIds.map((uid) => CACHE_KEYS.userProjects(uid)),
      ...workItemIds.map((wid) => `flux:wi:work-item:${wid}`),
    ];
    try {
      await Promise.all(keys.map((k) => this.cache!.del(k)));
    } catch (_err) {
      // Best effort cache invalidation
    }
  }

  /**
   * Find archived projects accessible by a user.
   */
  async findArchived(userId: string): Promise<{ projects: EnrichedProject[] }> {
    const projects = await this.archiveRepo.findArchivedProjectsByUser(userId);
    const sharedProjectIds = projects
      .filter((p) => p.createdById !== userId)
      .map((p) => p.id);

    const [membershipMap, favoriteIds] = await Promise.all([
      this.coreRepo.findMembershipsForUser(sharedProjectIds, userId),
      this.coreRepo.findUserFavoriteProjectIds?.(userId) ??
        Promise.resolve(new Set<string>()),
    ]);

    const enriched = enrichArchivedProjectsForUser(
      projects,
      userId,
      membershipMap,
      favoriteIds,
    );

    return { projects: enriched };
  }

  /**
   * Archive a project (freeze & hide from active project lists).
   */
  async archive(
    projectId: string,
    userId?: string,
  ): Promise<{
    message: string;
    project: ProjectWithMembers;
  }> {
    const existing = await this.archiveRepo.findProjectById(projectId);
    assertProjectArchiveTransition(existing, projectId, true);

    const archived = await this.archiveRepo.archiveProject(existing.id);
    const memberIds = archived.members?.map((m) => m.userId) || [];
    await this.invalidateProjectCache(existing.id, memberIds);

    this.eventEmitter?.emit(
      'project.archived',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: existing.id,
        verb: 'archived',
        actorId: userId || '',
        projectId: existing.id,
      }),
    );

    return {
      message: 'Project archived successfully',
      project: archived,
    };
  }

  /**
   * Unarchive/restore an archived project to active status.
   */
  async unarchive(
    projectId: string,
    userId?: string,
  ): Promise<{
    message: string;
    project: ProjectWithMembers;
  }> {
    const existing = await this.archiveRepo.findProjectById(projectId);
    assertProjectArchiveTransition(existing, projectId, false);

    const restored = await this.archiveRepo.unarchiveProject(existing.id);
    const memberIds = restored.members?.map((m) => m.userId) || [];
    await this.invalidateProjectCache(existing.id, memberIds);

    this.eventEmitter?.emit(
      'project.unarchived',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: existing.id,
        verb: 'restored',
        actorId: userId || '',
        projectId: existing.id,
      }),
    );

    return {
      message: 'Project restored from archive successfully',
      project: restored,
    };
  }

  /**
   * Read or compute project archive counts with a 20s Redis cache + Single-Flight coalescer
   * so 500-1000 concurrent users never cause a COUNT(*) cache stampede on PostgreSQL.
   */
  private async resolveArchiveCounts(
    canonicalId: string,
    search?: string,
  ): Promise<ArchiveCounts> {
    const trimmedSearch = search?.trim();
    const cacheKey = archiveCountsCacheKey(canonicalId);

    if (!trimmedSearch && this.cache) {
      let cached: ArchiveCounts | null | undefined;
      try {
        cached = await this.cache.get<ArchiveCounts>(cacheKey);
      } catch (_err) {
        // Fallback to DB on cache miss/error
      }
      if (cached && typeof cached.total === 'number') {
        return cached;
      }
    }

    const flightKey = trimmedSearch
      ? `${canonicalId}::${trimmedSearch}`
      : canonicalId;
    const existingFlight = this.inflightCountLoads.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }

    const loadPromise = (async (): Promise<ArchiveCounts> => {
      const workItemsCount = await this.strategies!.workItems.count(
        canonicalId,
        trimmedSearch,
      );

      const counts: ArchiveCounts = {
        workItems: workItemsCount,
        total: workItemsCount,
      };

      if (!trimmedSearch && this.cache) {
        try {
          await this.cache.set(cacheKey, counts, ARCHIVE_COUNTS_TTL_SECONDS);
        } catch (_err) {
          // Best-effort cache write
        }
      }

      return counts;
    })().finally(() => {
      this.inflightCountLoads.delete(flightKey);
    });

    this.inflightCountLoads.set(flightKey, loadPromise);
    return loadPromise;
  }

  /**
   * Get project-scoped archived work items strictly for a single project.
   * Uses GoF Strategy Registry with O(log N + K) keyset cursor pagination + Redis-cached counts.
   */
  async getProjectArchives(
    projectId: string,
    query: QueryProjectArchivesDto = {},
  ): Promise<ProjectScopedArchivesResult> {
    const includeWorkItems = true;

    // Backward-compatible fallback if ArchiveService is instantiated without strategies in legacy tests
    if (!this.strategies) {
      const workItems = await this.archiveRepo.findProjectArchivedWorkItems(
        projectId,
        query.search,
      );

      return {
        spaceId: projectId,
        workItems,
        counts: {
          workItems: workItems.length,
          total: workItems.length,
        },
        pagination: {
          workItems: { nextCursor: null, hasMore: false },
        },
      };
    }

    const canonicalId =
      await this.archiveRepo.resolveCanonicalProjectId(projectId);
    if (!canonicalId) {
      return {
        spaceId: projectId,
        workItems: [],
        counts: { workItems: 0, total: 0 },
        pagination: {
          workItems: { nextCursor: null, hasMore: false },
        },
      };
    }

    const limit = clampArchiveLimit(query.limit);
    const workItemParams = {
      search: query.search,
      cursor: query.type === 'work-items' ? query.cursor : undefined,
      limit,
    };
    const [workItemSlice, counts] = await Promise.all([
      includeWorkItems
        ? this.strategies.workItems.list(canonicalId, workItemParams)
        : Promise.resolve({ items: [], nextCursor: null, hasMore: false }),
      this.resolveArchiveCounts(canonicalId, query.search),
    ]);

    return {
      spaceId: canonicalId,
      workItems: workItemSlice.items,
      counts,
      pagination: {
        workItems: {
          nextCursor: workItemSlice.nextCursor,
          hasMore: workItemSlice.hasMore,
        },
      },
    };
  }

  /**
   * Archive active work items within a single project in bounded atomic batches.
   */
  async archiveProjectItems(
    projectId: string,
    dto: BulkArchiveProjectItemsDto,
    userId?: string,
  ): Promise<Extract<ArchiveMutationOutcome, { kind: 'archive' }>> {
    const workItemIds = dto.workItemIds || dto.ids || [];

    if (workItemIds.length === 0) {
      throw new BadRequestException('No item IDs provided to archive');
    }

    const canonicalId =
      (await this.archiveRepo.resolveCanonicalProjectId(projectId)) ??
      projectId;

    const archivedWorkItems =
      this.strategies && workItemIds.length > 0
        ? await this.strategies.workItems.archive(canonicalId, workItemIds)
        : 0;

    await this.invalidateProjectCache(
      canonicalId,
      userId ? [userId] : [],
      workItemIds,
    );

    if (archivedWorkItems > 0) {
      this.eventEmitter?.emit('work-item.bulk-archived', {
        projectId: canonicalId,
        itemIds: workItemIds,
        actorId: userId || '',
      });
    }

    return {
      kind: 'archive',
      success: true,
      archivedWorkItems,
      message: `Archived ${archivedWorkItems} work item(s)`,
    };
  }

  /**
   * Restore archived work items within a single project in bounded atomic batches.
   */
  async restoreProjectItems(
    projectId: string,
    dto: BulkRestoreProjectArchivesDto,
    userId?: string,
  ): Promise<Extract<ArchiveMutationOutcome, { kind: 'restore' }>> {
    const workItemIds = dto.workItemIds || dto.ids || [];

    if (workItemIds.length === 0) {
      throw new BadRequestException('No archived item IDs provided to restore');
    }

    const canonicalId =
      (await this.archiveRepo.resolveCanonicalProjectId(projectId)) ??
      projectId;

    const restoredWorkItems =
      this.strategies && workItemIds.length > 0
        ? await this.strategies.workItems.restore(canonicalId, workItemIds)
        : workItemIds.length > 0
          ? await this.archiveRepo.restoreProjectWorkItems(
              projectId,
              workItemIds,
            )
          : 0;

    await this.invalidateProjectCache(
      canonicalId,
      userId ? [userId] : [],
      workItemIds,
    );

    if (restoredWorkItems > 0) {
      this.eventEmitter?.emit('work-item.bulk-restored', {
        projectId: canonicalId,
        itemIds: workItemIds,
        actorId: userId || '',
      });
    }

    return {
      kind: 'restore',
      success: true,
      restoredWorkItems,
      message: `Restored ${restoredWorkItems} work item(s)`,
    };
  }

  /**
   * Move archived work items to Work Item Trash.
   */
  async deleteProjectArchives(
    projectId: string,
    dto: BulkDeleteProjectArchivesDto,
    userId?: string,
  ): Promise<Extract<ArchiveMutationOutcome, { kind: 'delete' }>> {
    const workItemIds = dto.workItemIds || [];

    if (workItemIds.length === 0) {
      throw new BadRequestException('No archived item IDs provided to delete');
    }

    const canonicalId =
      (await this.archiveRepo.resolveCanonicalProjectId(projectId)) ??
      projectId;

    const deletedWorkItems =
      this.strategies && workItemIds.length > 0
        ? await this.strategies.workItems.moveToTrash(canonicalId, workItemIds)
        : 0;

    await this.invalidateProjectCache(
      canonicalId,
      userId ? [userId] : [],
      workItemIds,
    );

    if (deletedWorkItems > 0) {
      for (const itemId of workItemIds) {
        this.eventEmitter?.emit('work-item.deleted', {
          projectId: canonicalId,
          entityId: itemId,
          actorId: userId || '',
        });
      }
    }

    return {
      kind: 'delete',
      success: true,
      deletedWorkItems,
      message: `Moved ${deletedWorkItems} work item(s) to trash`,
    };
  }

  /**
   * Archive one or more work items within a single project in a bounded atomic batch.
   */
  async archiveProjectWorkItems(
    projectId: string,
    dto: BulkArchiveWorkItemsDto,
    userId?: string,
  ): Promise<{ success: true; archivedWorkItems: number; message: string }> {
    const workItemIds = dto.workItemIds || [];
    if (workItemIds.length === 0) {
      throw new BadRequestException('No work item IDs provided to archive');
    }

    const canonicalId =
      (await this.archiveRepo.resolveCanonicalProjectId(projectId)) ??
      projectId;

    const archivedWorkItems = this.strategies
      ? await this.strategies.workItems.archive(canonicalId, workItemIds)
      : 0;

    await this.invalidateProjectCache(
      canonicalId,
      userId ? [userId] : [],
      workItemIds,
    );

    if (archivedWorkItems > 0) {
      this.eventEmitter?.emit('work-item.bulk-archived', {
        projectId: canonicalId,
        itemIds: workItemIds,
        actorId: userId || '',
      });
    }

    return {
      success: true,
      archivedWorkItems,
      message: `Archived ${archivedWorkItems} work item(s)`,
    };
  }
}

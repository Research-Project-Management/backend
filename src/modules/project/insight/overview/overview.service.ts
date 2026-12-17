import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { OVERVIEW_REDIS_KEYS } from './constants/redis-keys.constant';
import { assembleProjectOverview } from './domain/overview.mapper';
import { OverviewRepository } from './repositories/overview.repository';
import type { ProjectOverview } from './types/overview.types';

@Injectable()
export class OverviewService {
  /** Single-flight coalescer preventing 6-query overview stampede under 500-1000 concurrent users */
  private readonly inflight = new Map<string, Promise<ProjectOverview>>();

  constructor(
    private readonly overviewRepo: OverviewRepository,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async getProjectOverview(projectId: string): Promise<ProjectOverview> {
    const cacheKey = OVERVIEW_REDIS_KEYS.project(projectId);

    if (this.cache) {
      let cached: ProjectOverview | null | undefined;
      try {
        cached = await this.cache.get<ProjectOverview>(cacheKey);
      } catch (_err) {
        // Fallback to DB on cache read failure
      }
      if (cached) return cached;
    }

    const existing = this.inflight.get(projectId);
    if (existing) return existing;

    const loadPromise = (async (): Promise<ProjectOverview> => {
      const [project, spaceIds] = await Promise.all([
        this.overviewRepo.findProjectInfo(projectId),
        this.overviewRepo.resolveSpaceIds(projectId),
      ]);

      if (!project) {
        throw new NotFoundException(`Project with ID "${projectId}" not found`);
      }

      const [
        members,
        recentPages,
        recentLibraryItems,
        milestoneFocus,
        latestProjectUpdate,
        summary,
      ] = await Promise.all([
        this.overviewRepo.findProjectMembers(projectId),
        this.overviewRepo.findRecentPages(spaceIds),
        this.overviewRepo.findRecentLibraryItems(spaceIds),
        this.overviewRepo.findMilestoneFocus(projectId),
        this.overviewRepo.findLatestProjectUpdate(projectId),
        this.overviewRepo.findSummary(projectId, spaceIds),
      ]);

      const assembled = assembleProjectOverview({
        project,
        members,
        recentPages,
        recentLibraryItems,
        milestoneFocus,
        latestProjectUpdate,
        summary,
      });

      if (this.cache) {
        try {
          await this.cache.set(
            cacheKey,
            assembled,
            OVERVIEW_REDIS_KEYS.ttlSeconds,
          );
        } catch (_err) {
          // Best-effort cache write
        }
      }

      return assembled;
    })().finally(() => {
      this.inflight.delete(projectId);
    });

    this.inflight.set(projectId, loadPromise);
    return loadPromise;
  }
}

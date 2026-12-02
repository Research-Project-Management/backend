import { Injectable, NotFoundException } from '@nestjs/common';
import { assembleProjectOverview } from './domain/overview.mapper';
import { OverviewRepository } from './repositories/overview.repository';
import type { ProjectOverview } from './types/overview.types';

@Injectable()
export class OverviewService {
  constructor(private readonly overviewRepo: OverviewRepository) {}

  async getProjectOverview(projectId: string): Promise<ProjectOverview> {
    const [project, spaceIds] = await Promise.all([
      this.overviewRepo.findProjectInfo(projectId),
      this.overviewRepo.resolveSpaceIds(projectId),
    ]);

    if (!project) {
      throw new NotFoundException(`Project with ID "${projectId}" not found`);
    }

    const [latestUpdate, members, recentPages, recentLibraryItems] =
      await Promise.all([
        this.overviewRepo.findLatestStatusUpdate(projectId),
        this.overviewRepo.findProjectMembers(projectId),
        this.overviewRepo.findRecentPages(spaceIds),
        this.overviewRepo.findRecentLibraryItems(spaceIds),
      ]);

    return assembleProjectOverview({
      project,
      latestUpdate,
      members,
      recentPages,
      recentLibraryItems,
    });
  }
}

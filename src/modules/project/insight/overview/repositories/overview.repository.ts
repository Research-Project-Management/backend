import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type {
  RawOverviewLibraryItem,
  RawOverviewMember,
  RawOverviewMilestoneFocus,
  RawOverviewProjectUpdate,
  RawOverviewPage,
  RawOverviewProject,
  RawOverviewSummary,
} from '../types/overview.types';

const RECENT_ASSETS_LIMIT = 5;
const MILESTONE_FOCUS_LIMIT = 3;

@Injectable()
export class OverviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProjectInfo(projectId: string): Promise<RawOverviewProject | null> {
    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        id: true,
        name: true,
        identifier: true,
        description: true,
        institution: true,
        state: {
          select: { name: true, group: true, color: true },
        },
        startDate: true,
        targetDate: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async resolveSpaceIds(projectId: string): Promise<string[]> {
    const space = await this.prisma.space.findFirst({
      where: { projectId },
      select: { id: true },
    });
    return Array.from(
      new Set([projectId, space?.id].filter((id): id is string => Boolean(id))),
    );
  }

  async findProjectMembers(projectId: string): Promise<RawOverviewMember[]> {
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId },
      select: {
        userId: true,
        role: true,
        user: { select: { profile: { select: { name: true, avatar: true } } } },
      },
    });

    return rows.map((row) => ({
      userId: row.userId,
      name: row.user.profile?.name ?? null,
      avatarUrl: row.user.profile?.avatar ?? null,
      role: row.role,
    }));
  }

  async findRecentPages(
    spaceIds: readonly string[],
  ): Promise<RawOverviewPage[]> {
    if (spaceIds.length === 0) return [];
    return this.prisma.page.findMany({
      where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: RECENT_ASSETS_LIMIT,
      select: {
        id: true,
        title: true,
        status: true,
        updatedAt: true,
      },
    });
  }

  async findRecentLibraryItems(
    spaceIds: readonly string[],
  ): Promise<RawOverviewLibraryItem[]> {
    if (spaceIds.length === 0) return [];
    return this.prisma.libraryItem.findMany({
      where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: RECENT_ASSETS_LIMIT,
      select: {
        id: true,
        title: true,
        year: true,
        firstAuthor: true,
        createdAt: true,
      },
    });
  }

  async findMilestoneFocus(
    projectId: string,
  ): Promise<RawOverviewMilestoneFocus[]> {
    const rows = await this.prisma.projectMilestone.findMany({
      where: { spaceId: projectId, status: 'active' },
      orderBy: [{ targetDate: 'asc' }, { sequence: 'asc' }],
      take: MILESTONE_FOCUS_LIMIT,
      select: {
        id: true,
        name: true,
        targetDate: true,
        status: true,
        workItems: {
          where: { deletedAt: null, archivedAt: null },
          select: { state: { select: { group: true } } },
        },
      },
    });

    return rows.map((row) => ({
      ...row,
      workItems: row.workItems.map((item) => ({
        completed: item.state.group === 'completed',
      })),
    }));
  }

  async findLatestProjectUpdate(
    projectId: string,
  ): Promise<RawOverviewProjectUpdate | null> {
    return this.prisma.projectUpdate.findFirst({
      where: { spaceId: projectId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        message: true,
        createdAt: true,
        createdBy: {
          select: { profile: { select: { name: true, avatar: true } } },
        },
      },
    });
  }

  async findSummary(
    projectId: string,
    spaceIds: readonly string[],
  ): Promise<RawOverviewSummary> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [
      workItems,
      completedWorkItems,
      overdueWorkItems,
      milestones,
      activeMilestones,
      completedMilestones,
      overdueMilestones,
      experiments,
      runs,
      completedRuns,
      failedRuns,
      libraryItems,
      pages,
    ] = await Promise.all([
      this.prisma.workItem.count({
        where: { spaceId: projectId, deletedAt: null, archivedAt: null },
      }),
      this.prisma.workItem.count({
        where: {
          spaceId: projectId,
          deletedAt: null,
          archivedAt: null,
          state: { group: 'completed' },
        },
      }),
      this.prisma.workItem.count({
        where: {
          spaceId: projectId,
          deletedAt: null,
          archivedAt: null,
          state: { group: { not: 'completed' } },
          dueDate: { lt: today },
        },
      }),
      this.prisma.projectMilestone.count({ where: { spaceId: projectId } }),
      this.prisma.projectMilestone.count({
        where: { spaceId: projectId, status: 'active' },
      }),
      this.prisma.projectMilestone.count({
        where: { spaceId: projectId, status: 'completed' },
      }),
      this.prisma.projectMilestone.count({
        where: {
          spaceId: projectId,
          status: 'active',
          targetDate: { lt: today },
        },
      }),
      this.prisma.experiment.count({
        where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
      }),
      this.prisma.experimentRun.count({
        where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
      }),
      this.prisma.experimentRun.count({
        where: {
          spaceId: { in: [...spaceIds] },
          deletedAt: null,
          status: 'completed',
        },
      }),
      this.prisma.experimentRun.count({
        where: {
          spaceId: { in: [...spaceIds] },
          deletedAt: null,
          status: 'failed',
        },
      }),
      spaceIds.length > 0
        ? this.prisma.libraryItem.count({
            where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
          })
        : Promise.resolve(0),
      spaceIds.length > 0
        ? this.prisma.page.count({
            where: { spaceId: { in: [...spaceIds] }, deletedAt: null },
          })
        : Promise.resolve(0),
    ]);

    return {
      workItems: {
        total: workItems,
        completed: completedWorkItems,
        overdue: overdueWorkItems,
      },
      milestones: {
        total: milestones,
        active: activeMilestones,
        completed: completedMilestones,
        overdue: overdueMilestones,
      },
      experiments: { total: experiments, runs, completedRuns, failedRuns },
      library: { total: libraryItems },
      pages: { total: pages },
    };
  }

  async findResources(projectId: string) {
    return this.prisma.entityAttachment.findMany({
      where: { entityType: 'project', entityId: projectId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        filename: true,
        url: true,
        size: true,
        mimeType: true,
        createdAt: true,
      },
    });
  }

  async createResource(input: {
    projectId: string;
    filename: string;
    url: string;
    mimeType: string;
    size?: number;
    createdById?: string;
  }) {
    return this.prisma.entityAttachment.create({
      data: {
        entityType: 'project',
        entityId: input.projectId,
        spaceId: input.projectId,
        filename: input.filename,
        url: input.url,
        mimeType: input.mimeType,
        size: input.size ?? 0,
        createdById: input.createdById ?? null,
      },
      select: {
        id: true,
        filename: true,
        url: true,
        size: true,
        mimeType: true,
        createdAt: true,
      },
    });
  }

  async deleteResource(projectId: string, resourceId: string) {
    await this.prisma.entityAttachment.deleteMany({
      where: {
        id: resourceId,
        entityType: 'project',
        entityId: projectId,
      },
    });
  }

  async getOverviewLayout(projectId: string): Promise<string[] | null> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { settings: true },
    });
    const settings =
      project?.settings && typeof project.settings === 'object'
        ? (project.settings as Record<string, unknown>)
        : null;
    const layout = settings?.overviewLayout;
    if (
      Array.isArray(layout) &&
      layout.every((item) => typeof item === 'string')
    ) {
      return layout;
    }
    return null;
  }

  async saveOverviewLayout(
    projectId: string,
    layout: string[],
  ): Promise<string[]> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { settings: true },
    });
    const current =
      project?.settings && typeof project.settings === 'object'
        ? (project.settings as Record<string, unknown>)
        : {};
    await this.prisma.project.update({
      where: { id: projectId },
      data: {
        settings: {
          ...current,
          overviewLayout: layout,
        },
      },
    });
    return layout;
  }
}

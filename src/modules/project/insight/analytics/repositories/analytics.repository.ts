import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type {
  BlockingRelationRow,
  BreakdownWorkItemRow,
  MemberAssetContributionRow,
  ResearchAssetsMetrics,
  SummaryMilestoneRow,
  SummaryWorkItemRow,
  ThroughputWorkItemRow,
} from '../types/analytics.types';

@Injectable()
export class AnalyticsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async resolveProjectContext(projectId: string): Promise<{
    projectName: string;
    memberCount: number;
    spaceIds: string[];
  }> {
    const [project, space, memberCount] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: projectId, deletedAt: null },
        select: { name: true },
      }),
      this.prisma.space.findFirst({
        where: { projectId },
        select: { id: true },
      }),
      this.prisma.projectMember.count({
        where: { projectId },
      }),
    ]);

    const spaceIds = Array.from(
      new Set([projectId, space?.id].filter((id): id is string => Boolean(id))),
    );

    return {
      projectName: project?.name ?? 'Project',
      memberCount: Math.max(1, memberCount),
      spaceIds,
    };
  }

  async findResearchAssets(
    spaceIds: readonly string[],
  ): Promise<ResearchAssetsMetrics> {
    if (spaceIds.length === 0) {
      return {
        pagesCount: 0,
        openReviewComments: 0,
        libraryItemsCount: 0,
        annotationsCount: 0,
        experimentRunsCount: 0,
        verifiedCapsulesCount: 0,
      };
    }

    const ids = [...spaceIds];
    const [
      pagesCount,
      openReviewComments,
      libraryItemsCount,
      annotationsCount,
      experimentRunsCount,
      verifiedCapsulesCount,
    ] = await Promise.all([
      this.prisma.page.count({
        where: { spaceId: { in: ids }, deletedAt: null },
      }),
      this.prisma.docComment.count({
        where: {
          deletedAt: null,
          isResolved: false,
          doc: { spaceId: { in: ids }, deletedAt: null },
        },
      }),
      this.prisma.libraryItem.count({
        where: { spaceId: { in: ids }, deletedAt: null },
      }),
      this.prisma.annotation.count({
        where: {
          deletedAt: null,
          attachment: { item: { spaceId: { in: ids }, deletedAt: null } },
        },
      }),
      this.prisma.experimentRun.count({
        where: { spaceId: { in: ids }, deletedAt: null },
      }),
      this.prisma.experimentCapsule.count({
        where: { spaceId: { in: ids }, verificationStatus: 'verified' },
      }),
    ]);

    return {
      pagesCount,
      openReviewComments,
      libraryItemsCount,
      annotationsCount,
      experimentRunsCount,
      verifiedCapsulesCount,
    };
  }

  async findSummaryWorkItems(projectId: string): Promise<SummaryWorkItemRow[]> {
    const rows = await this.prisma.workItem.findMany({
      where: { projectId, deletedAt: null, archivedAt: null },
      select: {
        id: true,
        identifier: true,
        title: true,
        completed: true,
        dueDate: true,
        updatedAt: true,
        milestoneId: true,
        assigneeId: true,
        assignee: { select: { profile: { select: { name: true } } } },
        state: { select: { group: true } },
        assignees: {
          select: {
            userId: true,
            user: { select: { profile: { select: { name: true } } } },
          },
          take: 1,
        },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      identifier: row.identifier ?? null,
      title: row.title,
      stateGroup: row.state.group,
      completed: row.completed,
      dueDate: row.dueDate,
      updatedAt: row.updatedAt,
      milestoneId: row.milestoneId,
      hasAssignee: Boolean(row.assigneeId) || row.assignees.length > 0,
      primaryAssigneeName:
        row.assignee?.profile?.name ??
        row.assignees[0]?.user.profile?.name ??
        null,
    }));
  }

  async findProjectMilestones(
    projectId: string,
  ): Promise<SummaryMilestoneRow[]> {
    return this.prisma.projectMilestone.findMany({
      where: { projectId },
      orderBy: [{ targetDate: 'asc' }, { sequence: 'asc' }],
      select: {
        id: true,
        name: true,
        targetDate: true,
        status: true,
      },
    });
  }

  async findBlockingRelations(
    projectId: string,
  ): Promise<BlockingRelationRow[]> {
    return this.prisma.workItemRelation.findMany({
      where: {
        type: { in: ['blocks', 'blocked_by'] },
        sourceWorkItem: { projectId, deletedAt: null, archivedAt: null },
        targetWorkItem: { deletedAt: null, archivedAt: null },
      },
      select: {
        sourceId: true,
        targetId: true,
        type: true,
      },
    });
  }

  async findThroughputWorkItems(
    projectId: string,
    fromDate: Date,
  ): Promise<ThroughputWorkItemRow[]> {
    const rows = await this.prisma.workItem.findMany({
      where: {
        projectId,
        deletedAt: null,
        archivedAt: null,
        OR: [
          { createdAt: { gte: fromDate } },
          { updatedAt: { gte: fromDate } },
        ],
      },
      select: {
        createdAt: true,
        updatedAt: true,
        completed: true,
        state: { select: { group: true } },
      },
    });

    return rows.map((row) => ({
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      isCompleted: row.completed || row.state.group === 'completed',
    }));
  }

  async findBreakdownWorkItems(
    projectId: string,
    milestoneId?: string,
  ): Promise<BreakdownWorkItemRow[]> {
    const rows = await this.prisma.workItem.findMany({
      where: {
        projectId,
        deletedAt: null,
        archivedAt: null,
        ...(milestoneId ? { milestoneId } : {}),
      },
      select: {
        id: true,
        completed: true,
        priority: true,
        dueDate: true,
        milestoneId: true,
        milestone: { select: { name: true } },
        state: { select: { group: true } },
        assignee: {
          select: {
            id: true,
            profile: { select: { name: true, avatar: true } },
          },
        },
        assignees: {
          select: {
            user: {
              select: {
                id: true,
                profile: { select: { name: true, avatar: true } },
              },
            },
          },
        },
        labelAssignments: {
          select: {
            label: { select: { id: true, name: true, color: true } },
          },
        },
      },
    });

    return rows.map((row) => {
      const seenUserIds = new Set<string>();
      const assignees: Array<{
        userId: string;
        name: string;
        avatarUrl: string | null;
      }> = [];

      if (row.assignee) {
        seenUserIds.add(row.assignee.id);
        assignees.push({
          userId: row.assignee.id,
          name: row.assignee.profile?.name || 'Team member',
          avatarUrl: row.assignee.profile?.avatar ?? null,
        });
      }

      for (const co of row.assignees) {
        if (!seenUserIds.has(co.user.id)) {
          seenUserIds.add(co.user.id);
          assignees.push({
            userId: co.user.id,
            name: co.user.profile?.name || 'Team member',
            avatarUrl: co.user.profile?.avatar ?? null,
          });
        }
      }

      const labels = row.labelAssignments.map((assignment) => ({
        labelId: assignment.label.id,
        name: assignment.label.name,
        color: assignment.label.color,
      }));

      return {
        id: row.id,
        stateGroup: row.state.group,
        completed: row.completed,
        priority: row.priority,
        dueDate: row.dueDate,
        milestoneId: row.milestoneId ?? null,
        milestoneName: row.milestone?.name ?? null,
        assignees,
        labels,
      };
    });
  }

  async findMemberAssetContributions(
    projectId: string,
    spaceIds: readonly string[],
  ): Promise<MemberAssetContributionRow[]> {
    const ids = [...spaceIds];
    const [
      members,
      pageGroups,
      annotationGroups,
      libraryNoteGroups,
      libraryItemGroups,
      experimentRunGroups,
      docCommentGroups,
    ] = await Promise.all([
      this.prisma.projectMember.findMany({
        where: { projectId },
        select: {
          userId: true,
          user: {
            select: { profile: { select: { name: true, avatar: true } } },
          },
        },
      }),
      ids.length > 0
        ? this.prisma.page.groupBy({
            by: ['createdById'],
            where: {
              spaceId: { in: ids },
              deletedAt: null,
              createdById: { not: null },
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      ids.length > 0
        ? this.prisma.annotation.groupBy({
            by: ['createdById'],
            where: {
              deletedAt: null,
              attachment: { item: { spaceId: { in: ids }, deletedAt: null } },
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      ids.length > 0
        ? this.prisma.libraryNote.groupBy({
            by: ['createdById'],
            where: {
              spaceId: { in: ids },
              deletedAt: null,
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      ids.length > 0
        ? this.prisma.libraryItem.groupBy({
            by: ['createdById'],
            where: {
              spaceId: { in: ids },
              deletedAt: null,
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      ids.length > 0
        ? this.prisma.experimentRun.groupBy({
            by: ['createdById'],
            where: {
              spaceId: { in: ids },
              deletedAt: null,
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
      ids.length > 0
        ? this.prisma.docComment.groupBy({
            by: ['createdById'],
            where: {
              deletedAt: null,
              createdById: { not: null },
              doc: { spaceId: { in: ids }, deletedAt: null },
            },
            _count: { id: true },
          })
        : Promise.resolve([]),
    ]);

    const pagesByUser = new Map<string, number>();
    for (const g of pageGroups) {
      const { _count: groupCount } = g;
      if (g.createdById) pagesByUser.set(g.createdById, groupCount.id);
    }

    const notesByUser = new Map<string, number>();
    for (const g of annotationGroups) {
      const { _count: groupCount } = g;
      notesByUser.set(g.createdById, groupCount.id);
    }
    for (const g of libraryNoteGroups) {
      const { _count: groupCount } = g;
      notesByUser.set(
        g.createdById,
        (notesByUser.get(g.createdById) ?? 0) + groupCount.id,
      );
    }

    const libraryItemsByUser = new Map<string, number>();
    for (const g of libraryItemGroups) {
      const { _count: groupCount } = g;
      libraryItemsByUser.set(g.createdById, groupCount.id);
    }

    const experimentRunsByUser = new Map<string, number>();
    for (const g of experimentRunGroups) {
      const { _count: groupCount } = g;
      experimentRunsByUser.set(g.createdById, groupCount.id);
    }

    const reviewCommentsByUser = new Map<string, number>();
    for (const g of docCommentGroups) {
      const { _count: groupCount } = g;
      if (g.createdById) {
        reviewCommentsByUser.set(g.createdById, groupCount.id);
      }
    }

    return members.map((m) => ({
      userId: m.userId,
      name: m.user.profile?.name || 'Team member',
      avatarUrl: m.user.profile?.avatar ?? null,
      pagesCount: pagesByUser.get(m.userId) ?? 0,
      libraryNotesCount: notesByUser.get(m.userId) ?? 0,
      libraryItemsCount: libraryItemsByUser.get(m.userId) ?? 0,
      experimentRunsCount: experimentRunsByUser.get(m.userId) ?? 0,
      peerReviewCommentsCount: reviewCommentsByUser.get(m.userId) ?? 0,
    }));
  }

  async findWeeklyReportActivity(
    projectId: string,
    spaceIds: readonly string[],
    fromDate: Date,
  ) {
    const ids = [...spaceIds];
    const [completedWorkItems, recentLibraryItems, updatedPages] =
      await Promise.all([
        this.prisma.workItem.findMany({
          where: {
            projectId,
            deletedAt: null,
            archivedAt: null,
            updatedAt: { gte: fromDate },
            OR: [{ completed: true }, { state: { group: 'completed' } }],
          },
          orderBy: { updatedAt: 'desc' },
          take: 15,
          select: { identifier: true, title: true },
        }),
        ids.length > 0
          ? this.prisma.libraryItem.findMany({
              where: {
                spaceId: { in: ids },
                deletedAt: null,
                createdAt: { gte: fromDate },
              },
              orderBy: { createdAt: 'desc' },
              take: 10,
              select: { title: true, year: true },
            })
          : Promise.resolve([]),
        ids.length > 0
          ? this.prisma.page.findMany({
              where: {
                spaceId: { in: ids },
                deletedAt: null,
                updatedAt: { gte: fromDate },
              },
              orderBy: { updatedAt: 'desc' },
              take: 10,
              select: { title: true, status: true },
            })
          : Promise.resolve([]),
      ]);

    return { completedWorkItems, recentLibraryItems, updatedPages };
  }
}

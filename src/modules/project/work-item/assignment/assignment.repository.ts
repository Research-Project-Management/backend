import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { WorkItem, ProjectMember } from '@prisma/client';
import { ELIGIBLE_ASSIGNEE_ROLES } from './dto/assignment.dto';
import {
  USER_MINIMAL_SELECT,
  mapUserMinimal,
  buildWorkItemIdOrIdentifierWhere,
} from '@/modules/project/work-item/common/types/shared.types';

export type WorkItemWithProject = WorkItem & {
  /** JSON array of all assignee user IDs (multi-assignee). Prisma v6 field. */
  assigneeIds?: unknown;
  assignees?: Array<{
    userId: string;
    isPrimary: boolean;
    assignedAt?: Date;
  }>;
  project?: {
    id: string;
    settings?: unknown;
  } | null;
  assignee?: {
    id: string;
    name: string;
    email: string | null;
    avatar: string | null;
  } | null;
};

@Injectable()
export class AssignmentRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async findWorkItemWithProject(
    workItemId: string,
  ): Promise<WorkItemWithProject | null> {
    const item = await this.prismaService.workItem.findFirst({
      where: buildWorkItemIdOrIdentifierWhere(workItemId),
      include: {
        space: {
          select: {
            id: true,
            project: {
              select: {
                id: true,
                settings: true,
              },
            },
          },
        },
        assignee: {
          select: USER_MINIMAL_SELECT,
        },
        assignees: {
          select: {
            userId: true,
            isPrimary: true,
            assignedAt: true,
          },
          orderBy: [{ isPrimary: 'desc' }, { assignedAt: 'asc' }],
        },
      },
    });
    if (!item) return null;
    const { space, ...rest } = item;
    return {
      ...rest,
      project: space.project,
      assignee: mapUserMinimal(item.assignee),
    };
  }

  async findProjectMember(
    projectId: string,
    userId: string,
  ): Promise<ProjectMember | null> {
    return this.prismaService.projectMember.findUnique({
      where: {
        projectId_userId: {
          projectId,
          userId,
        },
      },
      include: {
        user: {
          select: USER_MINIMAL_SELECT,
        },
      },
    });
  }

  async findProjectMembers(
    projectId: string,
    userIds: string[],
  ): Promise<ProjectMember[]> {
    if (!userIds.length) return [];
    return this.prismaService.projectMember.findMany({
      where: {
        projectId,
        userId: { in: userIds },
      },
      include: {
        user: {
          select: USER_MINIMAL_SELECT,
        },
      },
    });
  }

  async findEligibleAssignees(projectId: string): Promise<
    (ProjectMember & {
      user: {
        id: string;
        name: string;
        email: string | null;
        avatar: string | null;
      };
    })[]
  > {
    const members = await this.prismaService.projectMember.findMany({
      where: {
        projectId,
        role: {
          in: [...ELIGIBLE_ASSIGNEE_ROLES],
        },
      },
      include: {
        user: {
          select: USER_MINIMAL_SELECT,
        },
      },
      orderBy: {
        joinedAt: 'asc',
      },
    });

    return members.map((m) => ({
      ...m,
      user: mapUserMinimal(m.user),
    }));
  }

  async assignWorkItem(
    workItemId: string,
    assigneeId: string | null,
  ): Promise<WorkItem> {
    return this.prismaService.$transaction(async (tx) => {
      const updated = await tx.workItem.update({
        where: { id: workItemId },
        data: assigneeId
          ? {
              assignee: { connect: { id: assigneeId } },
            }
          : {
              assignee: { disconnect: true },
            },
      });

      await tx.workItemAssignee.deleteMany({
        where: { workItemId },
      });

      if (assigneeId) {
        await tx.workItemAssignee.create({
          data: {
            workItemId,
            userId: assigneeId,
            isPrimary: true,
          },
        });
      }

      return updated;
    });
  }

  async bulkAssignWorkItems(
    spaceId: string,
    workItemIds: string[],
    assigneeId: string | null,
  ): Promise<number> {
    return this.prismaService.$transaction(async (tx) => {
      const matched = await tx.workItem.findMany({
        where: {
          id: { in: workItemIds },
          spaceId,
          deletedAt: null,
        },
        select: { id: true },
      });
      const scopedIds = matched.map((m) => m.id);
      if (scopedIds.length === 0) {
        return 0;
      }

      const result = await tx.workItem.updateMany({
        where: {
          id: { in: scopedIds },
          spaceId,
          deletedAt: null,
        },
        data: {
          assigneeId: assigneeId || null,
        },
      });

      await tx.workItemAssignee.deleteMany({
        where: { workItemId: { in: scopedIds } },
      });

      if (assigneeId) {
        await tx.workItemAssignee.createMany({
          data: scopedIds.map((workItemId) => ({
            workItemId,
            userId: assigneeId,
            isPrimary: true,
          })),
          skipDuplicates: true,
        });
      }

      return result.count;
    });
  }

  /**
   * Persist the full assignee list and sync the primary assigneeId.
   */
  async setAssigneeIds(
    workItemId: string,
    assigneeIds: string[],
    primaryAssigneeId: string | null,
  ): Promise<void> {
    await this.prismaService.$transaction([
      this.prismaService.workItem.update({
        where: { id: workItemId },
        data: {
          assigneeId: primaryAssigneeId,
        },
      }),
      this.prismaService.workItemAssignee.deleteMany({
        where: { workItemId },
      }),
      ...(assigneeIds.length > 0
        ? [
            this.prismaService.workItemAssignee.createMany({
              data: assigneeIds.map((userId) => ({
                workItemId,
                userId,
                isPrimary: userId === primaryAssigneeId,
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  /**
   * Resolve an ordered list of user IDs into user objects.
   */
  async findUsersByIds(userIds: string[]): Promise<
    {
      id: string;
      name: string | null;
      email: string | null;
      avatar: string | null;
    }[]
  > {
    if (userIds.length === 0) return [];

    const users = await this.prismaService.user.findMany({
      where: { id: { in: userIds } },
      select: USER_MINIMAL_SELECT,
    });

    // Preserve the original order (important: primary assignee is first)
    const userMap = new Map(users.map((u) => [u.id, mapUserMinimal(u)]));
    return userIds
      .map((id) => userMap.get(id))
      .filter(
        (userItem): userItem is NonNullable<typeof userItem> => !!userItem,
      );
  }
}

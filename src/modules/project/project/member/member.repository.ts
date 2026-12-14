import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { Role, Prisma } from '@prisma/client';
import { MinimalUser } from '../core/types/project.type';
import { ProjectMemberWithUser, FindMembersOptions } from './types/member.type';
import { isUuid } from '@/core';

const USER_SELECT = {
  id: true,
  email: true,
  profile: {
    select: {
      name: true,
      avatar: true,
    },
  },
} as const;

function mapMember<
  T extends {
    user: {
      id: string;
      email: string | null;
      profile?: { name: string; avatar: string | null } | null;
    };
  },
>(member: T): Omit<T, 'user'> & { user: MinimalUser } {
  return {
    ...member,
    user: {
      id: member.user.id,
      email: member.user.email,
      name: member.user.profile?.name ?? 'User',
      avatar: member.user.profile?.avatar ?? null,
    },
  };
}

@Injectable()
export class MemberRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Find a specific member in a project.
   */
  async findMember(
    projectId: string,
    userId: string,
  ): Promise<ProjectMemberWithUser | null> {
    if (!isUuid(projectId) || !isUuid(userId)) return null;

    const member = await this.prisma.projectMember.findUnique({
      where: {
        projectId_userId: {
          projectId,
          userId,
        },
      },
      include: {
        user: { select: USER_SELECT },
      },
    });

    return member ? mapMember(member) : null;
  }

  /**
   * Find all members in a project with optional filters and pagination.
   */
  async findMembers(
    projectId: string,
    options?: FindMembersOptions,
  ): Promise<ProjectMemberWithUser[]> {
    if (!isUuid(projectId)) return [];

    const where: Prisma.ProjectMemberWhereInput = {
      projectId,
      ...(options?.role && { role: options.role }),
      ...(options?.search && {
        user: {
          OR: [
            {
              profile: {
                name: { contains: options.search, mode: 'insensitive' },
              },
            },
            { email: { contains: options.search, mode: 'insensitive' } },
          ],
        },
      }),
    };

    const members = await this.prisma.projectMember.findMany({
      where,
      include: {
        user: { select: USER_SELECT },
      },
      orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
      ...(options?.take ? { take: options.take } : {}),
      ...(options?.skip ? { skip: options.skip } : {}),
    });

    return members.map(mapMember);
  }

  /**
   * Count members matching filter criteria.
   */
  async countMembers(
    projectId: string,
    options?: {
      role?: Role;
      search?: string;
    },
  ): Promise<number> {
    if (!isUuid(projectId)) return 0;

    const where: Prisma.ProjectMemberWhereInput = {
      projectId,
      ...(options?.role && { role: options.role }),
      ...(options?.search && {
        user: {
          OR: [
            {
              profile: {
                name: { contains: options.search, mode: 'insensitive' },
              },
            },
            { email: { contains: options.search, mode: 'insensitive' } },
          ],
        },
      }),
    };

    return this.prisma.projectMember.count({ where });
  }

  /**
   * Add a member to a project.
   */
  async createMember(
    projectId: string,
    userId: string,
    role: Role,
  ): Promise<ProjectMemberWithUser> {
    const member = await this.prisma.projectMember.create({
      data: {
        projectId,
        userId,
        role,
      },
      include: {
        user: { select: USER_SELECT },
      },
    });

    return mapMember(member);
  }

  /**
   * Update a member's role in a project.
   */
  async updateMemberRole(
    projectId: string,
    userId: string,
    role: Role,
  ): Promise<ProjectMemberWithUser> {
    const member = await this.prisma.projectMember.update({
      where: {
        projectId_userId: {
          projectId,
          userId,
        },
      },
      data: { role },
      include: {
        user: { select: USER_SELECT },
      },
    });

    return mapMember(member);
  }

  /**
   * Delete a membership record.
   */
  async deleteMember(projectId: string, userId: string): Promise<void> {
    if (!isUuid(projectId) || !isUuid(userId)) return;

    await this.prisma.projectMember.delete({
      where: {
        projectId_userId: {
          projectId,
          userId,
        },
      },
    });
  }

  /**
   * Count how many members currently have the 'owner' role in a project.
   */
  async countOwners(projectId: string): Promise<number> {
    if (!isUuid(projectId)) return 0;

    return this.prisma.projectMember.count({
      where: {
        projectId,
        role: Role.owner,
      },
    });
  }

  /**
   * Verify that a user exists and is not soft-deleted.
   */
  async findUser(userId: string): Promise<MinimalUser | null> {
    if (!isUuid(userId)) return null;

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: USER_SELECT,
    });
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      name: user.profile?.name ?? 'User',
      avatar: user.profile?.avatar ?? null,
    };
  }

  /**
   * Check if project exists.
   */
  async findProject(projectId: string): Promise<{
    id: string;
  } | null> {
    if (!isUuid(projectId)) return null;

    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        id: true,
      },
    });
  }

  /**
   * Unassign active work items assigned to a member who is leaving/removed from the project.
   * Cleans up co-assignees, promotes next remaining assignee when primary leaves, and removes
   * membership from project chat channels inside a transaction.
   */
  async unassignMemberWorkItems(
    projectId: string,
    userId: string,
  ): Promise<number> {
    const affectedIds = await this.cleanupMemberAssignmentsTx(
      this.prisma,
      projectId,
      userId,
    );
    return affectedIds.length;
  }

  private async cleanupMemberAssignmentsTx(
    db: Prisma.TransactionClient | PrismaService,
    projectId: string,
    userId: string,
  ): Promise<string[]> {
    if (!isUuid(projectId) || !isUuid(userId)) return [];

    const affectedItems = await db.workItem.findMany({
      where: {
        projectId,
        deletedAt: null,
        OR: [{ assigneeId: userId }, { assignees: { some: { userId } } }],
      },
      select: {
        id: true,
        assigneeId: true,
        assignees: {
          where: { userId: { not: userId } },
          orderBy: [{ isPrimary: 'desc' }, { assignedAt: 'asc' }],
          select: { userId: true },
        },
      },
    });

    await db.workItemAssignee.deleteMany({
      where: {
        userId,
        workItem: { projectId },
      },
    });

    await db.conversationMember.deleteMany({
      where: {
        userId,
        conversation: { projectId },
      },
    });

    const primaryClearedIds: string[] = [];
    for (const item of affectedItems) {
      if (item.assigneeId !== userId) continue;
      const replacement = item.assignees[0];
      if (replacement) {
        await db.workItem.update({
          where: { id: item.id },
          data: { assigneeId: replacement.userId },
        });
        await db.workItemAssignee.update({
          where: {
            workItemId_userId: {
              workItemId: item.id,
              userId: replacement.userId,
            },
          },
          data: { isPrimary: true },
        });
      } else {
        primaryClearedIds.push(item.id);
      }
    }

    if (primaryClearedIds.length > 0) {
      await db.workItem.updateMany({
        where: { id: { in: primaryClearedIds } },
        data: { assigneeId: null },
      });
    }

    return affectedItems.map((i) => i.id);
  }

  async removeMemberWithCleanup(
    projectId: string,
    userId: string,
  ): Promise<{
    blockedLastOwner: boolean;
    affectedWorkItemIds: string[];
  }> {
    if (!isUuid(projectId) || !isUuid(userId)) {
      return { blockedLastOwner: false, affectedWorkItemIds: [] };
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: { role: true },
      });
      if (!existing) {
        return { blockedLastOwner: false, affectedWorkItemIds: [] };
      }

      if (existing.role === Role.owner) {
        const ownerCount = await tx.projectMember.count({
          where: { projectId, role: Role.owner },
        });
        if (ownerCount <= 1) {
          return { blockedLastOwner: true, affectedWorkItemIds: [] };
        }
      }

      const affectedWorkItemIds = await this.cleanupMemberAssignmentsTx(
        tx,
        projectId,
        userId,
      );

      await tx.projectMember.delete({
        where: { projectId_userId: { projectId, userId } },
      });

      return { blockedLastOwner: false, affectedWorkItemIds };
    });
  }

  async updateMemberRoleAtomic(
    projectId: string,
    userId: string,
    role: Role,
  ): Promise<{
    blockedLastOwner: boolean;
    member?: ProjectMemberWithUser;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: { role: true },
      });
      if (!existing) {
        return { blockedLastOwner: false };
      }
      if (existing.role === Role.owner && role !== Role.owner) {
        const ownerCount = await tx.projectMember.count({
          where: { projectId, role: Role.owner },
        });
        if (ownerCount <= 1) {
          return { blockedLastOwner: true };
        }
      }

      const updated = await tx.projectMember.update({
        where: { projectId_userId: { projectId, userId } },
        data: { role },
        include: {
          user: { select: USER_SELECT },
        },
      });
      return { blockedLastOwner: false, member: mapMember(updated) };
    });
  }

  /**
   * Atomically transfer project ownership from current owner to another member.
   * Demotes current owner to coordinator and elevates target member to owner.
   */
  async transferOwnership(
    projectId: string,
    currentOwnerId: string,
    newOwnerId: string,
  ): Promise<{
    previousOwner: ProjectMemberWithUser;
    newOwner: ProjectMemberWithUser;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        select: { identifier: true },
      });
      if (project?.identifier) {
        const collision = await tx.project.findFirst({
          where: {
            id: { not: projectId },
            createdById: newOwnerId,
            identifier: project.identifier,
          },
          select: { id: true },
        });
        if (collision) {
          throw new ConflictException(
            `Target owner already has a project with identifier "${project.identifier}"`,
          );
        }
      }

      await tx.project.update({
        where: { id: projectId },
        data: { createdById: newOwnerId },
      });

      const previousOwner = await tx.projectMember.update({
        where: {
          projectId_userId: {
            projectId,
            userId: currentOwnerId,
          },
        },
        data: { role: Role.coordinator },
        include: {
          user: { select: USER_SELECT },
        },
      });

      const newOwner = await tx.projectMember.update({
        where: {
          projectId_userId: {
            projectId,
            userId: newOwnerId,
          },
        },
        data: { role: Role.owner },
        include: {
          user: { select: USER_SELECT },
        },
      });

      return {
        previousOwner: mapMember(previousOwner),
        newOwner: mapMember(newOwner),
      };
    });
  }
}

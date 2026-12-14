import { Injectable } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import {
  ProjectMinimal,
  PersonalProjectScope,
  PersonalMilestoneItem,
  UserWorkItem,
  UserProfileData,
  UserMinimal,
} from './types/your-work.types';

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

function mapUserMinimal(
  user: {
    id: string;
    email: string | null;
    profile?: { name: string; avatar: string | null } | null;
  } | null,
): UserMinimal | null {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.profile?.name ?? null,
    avatar: user.profile?.avatar ?? null,
  };
}

@Injectable()
export class YourWorkRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findUserWorkItems(
    projectId: string | undefined,
    userId: string,
  ): Promise<UserWorkItem[]> {
    const projectFilter = {
      ...(projectId ? { id: projectId } : {}),
      isArchived: false,
      deletedAt: null,
      OR: [{ createdById: userId }, { members: { some: { userId } } }],
    };

    const items = await this.prisma.workItem.findMany({
      where: {
        project: projectFilter,
        deletedAt: null,
        archivedAt: null,
        OR: [
          { assigneeId: userId },
          { createdById: userId },
          { assignees: { some: { userId } } },
        ],
      },
      include: {
        createdBy: { select: USER_SELECT },
        assignee: { select: USER_SELECT },
        assignees: {
          select: { userId: true },
        },
        project: {
          select: {
            id: true,
            name: true,
            avatar: true,
            identifier: true,
            states: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    return items.map((item) => ({
      ...item,
      authorId: item.createdById,
      columnId: item.stateId,
      assigneeIds: item.assignees.map((a) => a.userId),
      author: mapUserMinimal(item.createdBy)!,
      assignee: mapUserMinimal(item.assignee),
    }));
  }

  async findUserProfile(userId: string): Promise<UserProfileData | null> {
    if (!userId) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        createdAt: true,
        profile: {
          select: {
            name: true,
            avatar: true,
          },
        },
      },
    });

    if (!user) return null;

    return {
      id: user.id,
      email: user.email,
      name: user.profile?.name ?? null,
      avatar: user.profile?.avatar ?? null,
      createdAt: user.createdAt,
    };
  }

  async findUserProjects(
    projectId: string | undefined,
    userId: string,
  ): Promise<ProjectMinimal[]> {
    const whereClause = {
      ...(projectId ? { id: projectId } : {}),
      isActive: true,
      isArchived: false,
      deletedAt: null,
      OR: [{ createdById: userId }, { members: { some: { userId } } }],
    };

    return this.prisma.project.findMany({
      where: whereClause,
      select: {
        id: true,
        name: true,
        identifier: true,
        avatar: true,
        states: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findMemberProjectsWithRole(
    projectId: string | undefined,
    userId: string,
  ): Promise<PersonalProjectScope[]> {
    const projects = await this.prisma.project.findMany({
      where: {
        ...(projectId ? { id: projectId } : {}),
        OR: [{ createdById: userId }, { members: { some: { userId } } }],
        isActive: true,
        isArchived: false,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        identifier: true,
        avatar: true,
        states: true,
        createdById: true,
        members: {
          where: { userId },
          select: { role: true },
          take: 1,
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });

    return projects.map((p) => {
      const memberRole =
        p.createdById === userId ? 'owner' : (p.members[0]?.role ?? 'reviewer');
      const canWrite =
        memberRole === 'owner' ||
        memberRole === 'coordinator' ||
        memberRole === 'contributor';
      return {
        id: p.id,
        name: p.name,
        identifier: p.identifier,
        avatar: p.avatar,
        states: p.states,
        memberRole,
        canWrite,
      };
    });
  }

  async findCrossProjectWorkItems(
    projectId: string | undefined,
    userId: string,
  ): Promise<UserWorkItem[]> {
    const items = await this.prisma.workItem.findMany({
      where: {
        project: {
          ...(projectId ? { id: projectId } : {}),
          OR: [{ createdById: userId }, { members: { some: { userId } } }],
          isActive: true,
          isArchived: false,
          deletedAt: null,
        },
        deletedAt: null,
        archivedAt: null,
      },
      include: {
        createdBy: { select: USER_SELECT },
        assignee: { select: USER_SELECT },
        assignees: {
          select: { userId: true },
        },
        project: {
          select: {
            id: true,
            name: true,
            avatar: true,
            identifier: true,
            states: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 300,
    });

    return items.map((item) => ({
      ...item,
      authorId: item.createdById,
      columnId: item.stateId,
      assigneeIds: item.assignees.map((a) => a.userId),
      author: mapUserMinimal(item.createdBy)!,
      assignee: mapUserMinimal(item.assignee),
    }));
  }

  async findCrossProjectMilestones(
    projectId: string | undefined,
    userId: string,
  ): Promise<PersonalMilestoneItem[]> {
    const milestones = await this.prisma.projectMilestone.findMany({
      where: {
        project: {
          ...(projectId ? { id: projectId } : {}),
          OR: [{ createdById: userId }, { members: { some: { userId } } }],
          isActive: true,
          isArchived: false,
          deletedAt: null,
        },
      },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            identifier: true,
            avatar: true,
            states: true,
          },
        },
        workItems: {
          where: { deletedAt: null, archivedAt: null },
          select: { id: true, stateId: true, completed: true },
        },
      },
      orderBy: [{ targetDate: 'asc' }, { sequence: 'asc' }],
      take: 200,
    });

    return milestones.map((m) => {
      const statesList = Array.isArray(m.project.states)
        ? (m.project.states as Array<{ id?: string; group?: string }>)
        : [];
      const completedStateIds = new Set(
        statesList
          .filter((s) => s.group === 'completed' && typeof s.id === 'string')
          .map((s) => s.id as string),
      );
      const totalItems = m.workItems.length;
      const completedItems = m.workItems.filter(
        (wi) =>
          wi.completed ||
          (wi.stateId !== null && completedStateIds.has(wi.stateId)),
      ).length;
      const progress =
        totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

      return {
        id: m.id,
        projectId: m.projectId,
        name: m.name,
        description: m.description,
        targetDate: m.targetDate,
        status: m.status,
        sequence: m.sequence,
        project: {
          id: m.project.id,
          name: m.project.name,
          identifier: m.project.identifier,
          avatar: m.project.avatar,
        },
        totalItems,
        completedItems,
        progress,
      };
    });
  }

  async checkProjectAccess(
    projectId: string,
    userId: string,
  ): Promise<{
    exists: boolean;
    hasAccess: boolean;
    project?: ProjectMinimal;
  }> {
    if (!isUuid(projectId)) {
      return { exists: false, hasAccess: false };
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: {
        id: true,
        name: true,
        identifier: true,
        avatar: true,
        states: true,
        createdById: true,
        members: {
          where: { userId },
          select: { userId: true },
        },
      },
    });

    if (!project) {
      return { exists: false, hasAccess: false };
    }

    const hasAccess =
      project.createdById === userId ||
      (Array.isArray(project.members) && project.members.length > 0);

    return {
      exists: true,
      hasAccess,
      project: {
        id: project.id,
        name: project.name,
        identifier: project.identifier,
        avatar: project.avatar,
        states: project.states,
      },
    };
  }
}

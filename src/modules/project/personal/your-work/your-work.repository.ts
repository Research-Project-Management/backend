import { Injectable } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import {
  ProjectMinimal,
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
    spaceId: string | undefined,
    userId: string,
  ): Promise<UserWorkItem[]> {
    const projectFilter = {
      ...(spaceId ? { id: spaceId } : {}),
      isArchived: false,
      deletedAt: null,
      OR: [{ createdById: userId }, { members: { some: { userId } } }],
    };

    const items = await this.prisma.workItem.findMany({
      where: {
        // Your Work is user-scoped. Without a project filter, include the
        // user's personal space and every active project they can access.
        space: spaceId
          ? { project: projectFilter }
          : {
              OR: [
                { type: 'personal', ownerUserId: userId },
                { project: projectFilter },
              ],
            },
        deletedAt: null,
        archivedAt: null,
        OR: [
          { assigneeId: userId },
          { createdById: userId },
          { assignees: { some: { userId } } },
        ],
      },
      include: {
        state: { select: { group: true } },
        createdBy: { select: USER_SELECT },
        assignee: { select: USER_SELECT },
        assignees: {
          select: { userId: true },
        },
        space: {
          select: {
            id: true,
            type: true,
            workItemStates: true,
            project: {
              select: {
                id: true,
                name: true,
                avatar: true,
                identifier: true,
              },
            },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    return items.map((item) => {
      const { space, ...rest } = item;
      return {
        ...rest,
        authorId: item.createdById,
        columnId: item.stateId,
        completed: item.state.group === 'completed',
        assigneeIds: item.assignees.map((a) => a.userId),
        author: mapUserMinimal(item.createdBy)!,
        assignee: mapUserMinimal(item.assignee),
        project: {
          id: space.project?.id ?? item.spaceId,
          name: space.project?.name ?? 'Personal',
          avatar: space.project?.avatar ?? null,
          identifier: space.project?.identifier ?? null,
          states: space.workItemStates,
        },
      };
    });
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
    spaceId: string | undefined,
    userId: string,
  ): Promise<ProjectMinimal[]> {
    const whereClause = {
      ...(spaceId ? { id: spaceId } : {}),
      isActive: true,
      isArchived: false,
      deletedAt: null,
      OR: [{ createdById: userId }, { members: { some: { userId } } }],
    };

    const [personalSpace, projects] = await Promise.all([
      spaceId
        ? null
        : this.prisma.space.findFirst({
            where: { type: 'personal', ownerUserId: userId },
            select: {
              id: true,
              ownerUser: { select: { profile: { select: { avatar: true } } } },
              workItemStates: true,
            },
          }),
      this.prisma.project.findMany({
        where: whereClause,
        select: {
          id: true,
          name: true,
          identifier: true,
          avatar: true,
          space: { select: { workItemStates: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const personalProject: ProjectMinimal[] = personalSpace
      ? [
          {
            id: personalSpace.id,
            name: 'Personal',
            identifier: null,
            avatar: personalSpace.ownerUser?.profile?.avatar ?? null,
            states: personalSpace.workItemStates,
          },
        ]
      : [];

    return [
      ...personalProject,
      ...projects.map((p) => ({
        id: p.id,
        name: p.name,
        identifier: p.identifier,
        avatar: p.avatar,
        states: p.space?.workItemStates ?? [],
      })),
    ];
  }

  async checkSpaceAccess(
    spaceId: string,
    userId: string,
  ): Promise<{
    exists: boolean;
    hasAccess: boolean;
    project?: ProjectMinimal;
  }> {
    if (!isUuid(spaceId)) {
      return { exists: false, hasAccess: false };
    }
    const project = await this.prisma.project.findFirst({
      where: { id: spaceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        identifier: true,
        avatar: true,
        space: { select: { workItemStates: true } },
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
        states: project.space?.workItemStates ?? [],
      },
    };
  }
}

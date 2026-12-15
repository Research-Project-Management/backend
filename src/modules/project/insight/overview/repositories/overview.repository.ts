import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type {
  RawOverviewLibraryItem,
  RawOverviewMember,
  RawOverviewPage,
  RawOverviewProject,
} from '../types/overview.types';

const RECENT_ASSETS_LIMIT = 5;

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
}

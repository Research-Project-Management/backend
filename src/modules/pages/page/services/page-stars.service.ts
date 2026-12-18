import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';

@Injectable()
export class PageStarsService {
  constructor(private readonly prisma: PrismaService) {}

  private resolveTargetSpaceId(spaceId: string, userId: string): string {
    return spaceId && spaceId !== 'personal' && spaceId !== 'user'
      ? spaceId
      : userId;
  }

  async getStarredPageIds(spaceId: string, userId: string): Promise<string[]> {
    if (!userId) return [];
    const targetSpaceId = this.resolveTargetSpaceId(spaceId, userId);
    const rows = await this.prisma.pageStar.findMany({
      where: { userId, spaceId: targetSpaceId },
      select: { pageId: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => row.pageId);
  }

  async setPageStar(
    spaceId: string,
    pageId: string,
    userId: string,
    isStarred: boolean,
  ): Promise<{ pageId: string; isStarred: boolean }> {
    if (!userId) return { pageId, isStarred: false };
    const targetSpaceId = this.resolveTargetSpaceId(spaceId, userId);
    if (isStarred) {
      await this.prisma.pageStar.upsert({
        where: { pageId_userId: { pageId, userId } },
        create: { pageId, userId, spaceId: targetSpaceId },
        update: { spaceId: targetSpaceId },
      });
    } else {
      await this.prisma.pageStar.deleteMany({ where: { pageId, userId } });
    }
    return { pageId, isStarred };
  }
}

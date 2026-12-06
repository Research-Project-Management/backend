import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';

@Injectable()
export class PageFavoritesService {
  constructor(private readonly prisma: PrismaService) {}

  private resolveTargetSpaceId(spaceId: string, userId: string): string {
    return spaceId && spaceId !== 'personal' && spaceId !== 'user'
      ? spaceId
      : userId;
  }

  async getFavoritePageIds(spaceId: string, userId: string): Promise<string[]> {
    if (!userId) return [];
    const targetSpaceId = this.resolveTargetSpaceId(spaceId, userId);
    const rows = await this.prisma.pageFavorite.findMany({
      where: { userId, spaceId: targetSpaceId },
      select: { pageId: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => r.pageId);
  }

  async setPageFavorite(
    spaceId: string,
    pageId: string,
    userId: string,
    isFavorite: boolean,
  ): Promise<{ pageId: string; isFavorite: boolean }> {
    if (!userId) return { pageId, isFavorite: false };
    const targetSpaceId = this.resolveTargetSpaceId(spaceId, userId);
    if (isFavorite) {
      await this.prisma.pageFavorite.upsert({
        where: { pageId_userId: { pageId, userId } },
        create: { pageId, userId, spaceId: targetSpaceId },
        update: { spaceId: targetSpaceId },
      });
    } else {
      await this.prisma.pageFavorite.deleteMany({
        where: { pageId, userId },
      });
    }
    return { pageId, isFavorite };
  }
}

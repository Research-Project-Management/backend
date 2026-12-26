import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';

@Injectable()
export class PagePinsService {
  constructor(private readonly prisma: PrismaService) {}

  private resolveTargetSpaceId(spaceId: string): string {
    const normalized = spaceId?.trim();
    if (!normalized || normalized === 'personal' || normalized === 'user') {
      throw new BadRequestException('Canonical spaceId is required');
    }
    return normalized;
  }

  async getPinnedPageIds(spaceId: string, userId: string): Promise<string[]> {
    if (!userId) return [];
    const targetSpaceId = this.resolveTargetSpaceId(spaceId);
    const rows = await this.prisma.pagePin.findMany({
      where: { userId, spaceId: targetSpaceId },
      select: { pageId: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => row.pageId);
  }

  async setPagePin(
    spaceId: string,
    pageId: string,
    userId: string,
    isPinned: boolean,
  ): Promise<{ pageId: string; isPinned: boolean }> {
    if (!userId) return { pageId, isPinned: false };
    const targetSpaceId = this.resolveTargetSpaceId(spaceId);
    if (isPinned) {
      await this.prisma.pagePin.upsert({
        where: { pageId_userId: { pageId, userId } },
        create: { pageId, userId, spaceId: targetSpaceId },
        update: { spaceId: targetSpaceId },
      });
    } else {
      await this.prisma.pagePin.deleteMany({ where: { pageId, userId } });
    }
    return { pageId, isPinned };
  }
}

import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { isUUID } from 'class-validator';
import { Prisma, Sticky } from '@prisma/client';
import { uuidv7 } from './utils/sticky.utils';

export const USER_MINIMAL_SELECT = {
  id: true,
  email: true,
  profile: {
    select: {
      name: true,
      avatar: true,
    },
  },
} as const;

export type StickyWithUser = Prisma.StickyGetPayload<{
  include: {
    user: { select: typeof USER_MINIMAL_SELECT };
  };
}>;

@Injectable()
export class StickyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findStickyById(stickyId: string): Promise<StickyWithUser | null> {
    if (!isUUID(stickyId)) return null;
    return this.prisma.sticky.findFirst({
      where: { id: stickyId, deletedAt: null },
      include: {
        user: { select: USER_MINIMAL_SELECT },
      },
    });
  }

  async findStickiesByUserId(
    userId: string,
    search?: string,
  ): Promise<StickyWithUser[]> {
    if (!isUUID(userId)) return [];

    const where: Prisma.StickyWhereInput = {
      userId,
      deletedAt: null,
    };

    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { content: { contains: q, mode: 'insensitive' } },
      ];
    }

    return this.prisma.sticky.findMany({
      where,
      include: {
        user: { select: USER_MINIMAL_SELECT },
      },
      orderBy: { order: 'asc' },
    });
  }

  async countStickiesByUserId(userId: string): Promise<number> {
    if (!isUUID(userId)) return 0;
    return this.prisma.sticky.count({
      where: {
        userId,
        deletedAt: null,
      },
    });
  }

  async createSticky(
    data: Prisma.StickyCreateInput | Prisma.StickyUncheckedCreateInput,
  ): Promise<StickyWithUser> {
    const payload = {
      id: data.id ?? uuidv7(),
      ...data,
    };
    return this.prisma.sticky.create({
      data: payload as Prisma.StickyCreateInput,
      include: {
        user: { select: USER_MINIMAL_SELECT },
      },
    });
  }

  async updateSticky(
    stickyId: string,
    data: Prisma.StickyUpdateInput | Prisma.StickyUncheckedUpdateInput,
  ): Promise<StickyWithUser> {
    return this.prisma.sticky.update({
      where: { id: stickyId },
      data,
      include: {
        user: { select: USER_MINIMAL_SELECT },
      },
    });
  }

  async deleteSticky(stickyId: string): Promise<Sticky> {
    return this.prisma.sticky.update({
      where: { id: stickyId },
      data: { deletedAt: new Date() },
    });
  }

  async findStickiesByIds(stickyIds: string[]): Promise<Sticky[]> {
    const validIds = stickyIds.filter((id) => isUUID(id));
    if (validIds.length === 0) return [];
    return this.prisma.sticky.findMany({
      where: { id: { in: validIds }, deletedAt: null },
    });
  }

  async reorderStickies(stickyIds: string[]): Promise<Sticky[]> {
    const validIds = stickyIds.filter((id) => isUUID(id));
    if (validIds.length === 0) return [];
    const updates = validIds.map((id, index) =>
      this.prisma.sticky.update({
        where: { id },
        data: { order: index },
      }),
    );
    return this.prisma.$transaction(updates);
  }
}

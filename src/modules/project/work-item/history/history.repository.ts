import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { EntityType } from '@prisma/client';
import {
  USER_MINIMAL_SELECT,
  mapUserMinimal,
  resolveWorkItemUuid as resolveSharedWorkItemUuid,
} from '@/modules/project/work-item/common/types/shared.types';

@Injectable()
export class HistoryRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async resolveWorkItemUuid(
    workItemIdOrIdentifier: string,
  ): Promise<string | null> {
    return resolveSharedWorkItemUuid(
      this.prismaService,
      workItemIdOrIdentifier,
    );
  }

  async findWorkItemActivityEvents(
    workItemId: string,
    sort: 'asc' | 'desc' = 'desc',
    pagination?: { cursor?: string; limit?: number },
  ) {
    const itemUuid = await this.resolveWorkItemUuid(workItemId);
    if (!itemUuid) return [];
    const activeItem = await this.prismaService.workItem.findFirst({
      where: { id: itemUuid, deletedAt: null },
      select: { id: true },
    });
    if (!activeItem) return [];
    const take = Math.min(Math.max(pagination?.limit ?? 100, 1), 200);
    const events = await this.prismaService.activityEvent.findMany({
      where: {
        entityType: EntityType.work_item,
        entityId: itemUuid,
      },
      orderBy: { createdAt: sort },
      take,
      ...(pagination?.cursor
        ? { cursor: { id: pagination.cursor }, skip: 1 }
        : {}),
      include: {
        actor: {
          select: USER_MINIMAL_SELECT,
        },
      },
    });
    return events.map((e) => ({
      ...e,
      actor: mapUserMinimal(e.actor),
    }));
  }
}

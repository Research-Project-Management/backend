import { Injectable } from '@nestjs/common';
import { MilestoneStatus } from '@prisma/client';
import { PrismaService } from '@/core';
import { milestoneMapper } from './domain/milestone.mapper';
import type {
  CreateMilestoneData,
  MilestoneDetail,
  MilestoneWithProgress,
  UpdateMilestoneData,
} from './types/milestone.types';

@Injectable()
export class MilestoneRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async countActiveItemsForMilestone(
    milestoneId: string,
    spaceId?: string,
  ): Promise<{ totalItems: number; completedItems: number }> {
    const items = await this.prisma.workItem.findMany({
      where: {
        milestoneId,
        ...(spaceId ? { spaceId } : {}),
        deletedAt: null,
        archivedAt: null,
      },
      select: { state: { select: { group: true } } },
    });
    return {
      totalItems: items.length,
      completedItems: items.filter((item) => item.state.group === 'completed')
        .length,
    };
  }

  async findAllByProject(
    spaceId: string,
    status?: MilestoneStatus,
  ): Promise<MilestoneWithProgress[]> {
    const rows = await this.prisma.projectMilestone.findMany({
      where: {
        spaceId,
        ...(status ? { status } : {}),
      },
      orderBy: [
        { sequence: 'asc' },
        { targetDate: 'asc' },
        { createdAt: 'asc' },
      ],
    });

    if (rows.length === 0) {
      return [];
    }

    const milestoneIds = rows.map((r) => r.id);
    const countItems = await this.prisma.workItem.findMany({
      where: {
        spaceId,
        milestoneId: { in: milestoneIds },
        deletedAt: null,
        archivedAt: null,
      },
      select: {
        milestoneId: true,
        state: { select: { group: true } },
      },
    });

    const statsByMilestone = new Map<
      string,
      { totalItems: number; completedItems: number }
    >();
    for (const item of countItems) {
      if (!item.milestoneId) continue;
      const entry = statsByMilestone.get(item.milestoneId) ?? {
        totalItems: 0,
        completedItems: 0,
      };
      entry.totalItems += 1;
      if (item.state.group === 'completed') entry.completedItems += 1;
      statsByMilestone.set(item.milestoneId, entry);
    }

    return rows.map((row) => {
      const counts = statsByMilestone.get(row.id) ?? {
        totalItems: 0,
        completedItems: 0,
      };
      return milestoneMapper.toWithCounts(
        row,
        counts.totalItems,
        counts.completedItems,
      );
    });
  }

  async findById(
    spaceId: string,
    milestoneId: string,
  ): Promise<MilestoneDetail | null> {
    const [row, counts] = await Promise.all([
      this.prisma.projectMilestone.findFirst({
        where: { id: milestoneId, spaceId },
        include: {
          workItems: {
            where: { deletedAt: null, archivedAt: null },
            select: {
              id: true,
              identifier: true,
              title: true,
              priority: true,
              dueDate: true,
              state: {
                select: {
                  id: true,
                  name: true,
                  color: true,
                  group: true,
                },
              },
            },
            orderBy: [{ rank: 'asc' }, { createdAt: 'asc' }],
            take: 200,
          },
        },
      }),
      this.countActiveItemsForMilestone(milestoneId, spaceId),
    ]);

    return row
      ? milestoneMapper.toDetail(
          {
            ...row,
            workItems: row.workItems.map((item) => ({
              ...item,
              completed: item.state.group === 'completed',
            })),
          },
          counts,
        )
      : null;
  }

  async nextSequence(spaceId: string): Promise<number> {
    const agg = await this.prisma.projectMilestone.aggregate({
      where: { spaceId },
      _max: { sequence: true },
    });
    const { _max: maxValues } = agg;
    return (maxValues.sequence ?? -1) + 1;
  }

  async create(data: CreateMilestoneData): Promise<MilestoneWithProgress> {
    const created = await this.prisma.projectMilestone.create({
      data: {
        spaceId: data.spaceId,
        name: data.name,
        description: data.description ?? '',
        targetDate: data.targetDate ?? null,
        status: data.status ?? MilestoneStatus.active,
        sequence: data.sequence ?? 0,
        createdById: data.createdById ?? null,
      },
    });

    return milestoneMapper.toEmptyProgress(created);
  }

  async update(
    milestoneId: string,
    data: UpdateMilestoneData,
  ): Promise<MilestoneWithProgress> {
    const [updated, counts] = await Promise.all([
      this.prisma.projectMilestone.update({
        where: { id: milestoneId },
        data,
      }),
      this.countActiveItemsForMilestone(milestoneId),
    ]);

    return milestoneMapper.toWithCounts(
      updated,
      counts.totalItems,
      counts.completedItems,
    );
  }

  async delete(milestoneId: string): Promise<void> {
    await this.prisma.projectMilestone.delete({
      where: { id: milestoneId },
    });
  }

  async findProject(projectId: string): Promise<{ id: string } | null> {
    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { id: true },
    });
  }

  async ensurePersonalSpace(userId: string): Promise<void> {
    await this.prisma.space.upsert({
      where: { id: userId },
      create: {
        id: userId,
        type: 'personal',
        ownerUserId: userId,
      },
      update: {},
    });
  }

  async countValidWorkItems(
    spaceId: string,
    workItemIds: string[],
  ): Promise<number> {
    if (workItemIds.length === 0) return 0;
    return this.prisma.workItem.count({
      where: {
        spaceId,
        id: { in: workItemIds },
        deletedAt: null,
        archivedAt: null,
      },
    });
  }

  async linkWorkItems(
    spaceId: string,
    milestoneId: string,
    workItemIds: string[],
  ): Promise<number> {
    const result = await this.prisma.workItem.updateMany({
      where: {
        spaceId,
        id: { in: workItemIds },
        deletedAt: null,
        archivedAt: null,
      },
      data: { milestoneId },
    });
    return result.count;
  }

  async unlinkWorkItem(
    spaceId: string,
    milestoneId: string,
    workItemId: string,
  ): Promise<number> {
    const result = await this.prisma.workItem.updateMany({
      where: {
        id: workItemId,
        spaceId,
        milestoneId,
      },
      data: { milestoneId: null },
    });
    return result.count;
  }
}

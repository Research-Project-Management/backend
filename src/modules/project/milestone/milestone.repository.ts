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

  async findAllByProject(
    projectId: string,
    status?: MilestoneStatus,
  ): Promise<MilestoneWithProgress[]> {
    const rows = await this.prisma.projectMilestone.findMany({
      where: {
        projectId,
        ...(status ? { status } : {}),
      },
      include: {
        workItems: {
          where: { archivedAt: null },
          select: { completed: true },
        },
      },
      orderBy: [{ sequence: 'asc' }, { targetDate: 'asc' }, { createdAt: 'asc' }],
    });

    return rows.map((row) => milestoneMapper.toWithProgress(row));
  }

  async findById(
    projectId: string,
    milestoneId: string,
  ): Promise<MilestoneDetail | null> {
    const row = await this.prisma.projectMilestone.findFirst({
      where: { id: milestoneId, projectId },
      include: {
        workItems: {
          where: { archivedAt: null },
          select: {
            id: true,
            identifier: true,
            title: true,
            completed: true,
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
    });

    return row ? milestoneMapper.toDetail(row) : null;
  }

  async nextSequence(projectId: string): Promise<number> {
    const agg = await this.prisma.projectMilestone.aggregate({
      where: { projectId },
      _max: { sequence: true },
    });
    return (agg._max.sequence ?? -1) + 1;
  }

  async create(data: CreateMilestoneData): Promise<MilestoneWithProgress> {
    const created = await this.prisma.projectMilestone.create({
      data: {
        projectId: data.projectId,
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
    const updated = await this.prisma.projectMilestone.update({
      where: { id: milestoneId },
      data,
      include: {
        workItems: {
          where: { archivedAt: null },
          select: { completed: true },
        },
      },
    });

    return milestoneMapper.toWithProgress(updated);
  }

  async delete(milestoneId: string): Promise<void> {
    await this.prisma.projectMilestone.delete({
      where: { id: milestoneId },
    });
  }

  async linkWorkItems(
    projectId: string,
    milestoneId: string,
    workItemIds: string[],
  ): Promise<number> {
    const result = await this.prisma.workItem.updateMany({
      where: {
        projectId,
        id: { in: workItemIds },
        archivedAt: null,
      },
      data: { milestoneId },
    });
    return result.count;
  }

  async unlinkWorkItem(
    projectId: string,
    milestoneId: string,
    workItemId: string,
  ): Promise<number> {
    const result = await this.prisma.workItem.updateMany({
      where: {
        id: workItemId,
        projectId,
        milestoneId,
      },
      data: { milestoneId: null },
    });
    return result.count;
  }
}

import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { isUuid, PrismaService } from '@/core';
import {
  StateGroup,
  WorkItemState,
  DEFAULT_WORK_ITEM_STATES,
  getStateDefaultIcon,
} from './types/state.types';

@Injectable()
export class StateRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async findProjectById(projectId: string) {
    return this.prismaService.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
      },
    });
  }

  async findSpaceById(spaceId: string) {
    if (!isUuid(spaceId) || !this.prismaService.space?.findUnique) {
      return null;
    }
    return this.prismaService.space.findUnique({
      where: { id: spaceId },
      select: { id: true, type: true },
    });
  }

  async ensurePersonalSpace(userId: string) {
    if (!isUuid(userId) || !this.prismaService.space?.upsert) {
      return null;
    }
    return this.prismaService.space.upsert({
      where: { id: userId },
      create: {
        id: userId,
        type: 'personal',
        ownerUserId: userId,
      },
      update: {},
      select: { id: true, type: true },
    });
  }

  async findProjectStates(spaceId: string): Promise<WorkItemState[]> {
    let states = await this.prismaService.workItemState.findMany({
      where: { spaceId },
      orderBy: { sequence: 'asc' },
    });

    if (states.length === 0) {
      await this.seedDefaultStates(spaceId);
      states = await this.prismaService.workItemState.findMany({
        where: { spaceId },
        orderBy: { sequence: 'asc' },
      });
    }

    return states.map((s) => ({
      id: s.id,
      name: s.name,
      title: s.name,
      color: s.color,
      accentColor: s.color,
      icon: s.icon || getStateDefaultIcon(s.group as StateGroup),
      group: s.group as StateGroup,
      sequence: s.sequence,
      isDefault: s.isDefault,
      description: s.description || undefined,
    }));
  }

  async seedDefaultStates(spaceId: string): Promise<void> {
    await this.prismaService.workItemState.createMany({
      data: DEFAULT_WORK_ITEM_STATES.map((s) => ({
        name: s.name,
        color: s.color,
        icon: s.icon || getStateDefaultIcon(s.group),
        group: s.group,
        sequence: s.sequence,
        isDefault: s.isDefault,
        description: s.description || '',
        spaceId,
      })),
      skipDuplicates: true,
    });
  }

  async saveProjectStates(
    spaceId: string,
    states: WorkItemState[],
  ): Promise<WorkItemState[]> {
    const normalizedStates = states.map((s) => ({
      ...s,
      id: isUuid(s.id) ? s.id : randomUUID(),
    }));

    await this.prismaService.$transaction(
      normalizedStates.map((s) =>
        this.prismaService.workItemState.upsert({
          where: {
            id: s.id,
          },
          update: {
            name: s.name,
            color: s.color,
            icon: s.icon || getStateDefaultIcon(s.group),
            group: s.group,
            sequence: s.sequence,
            isDefault: s.isDefault ?? false,
            description: s.description || '',
          },
          create: {
            id: s.id,
            name: s.name,
            color: s.color,
            icon: s.icon || getStateDefaultIcon(s.group),
            group: s.group,
            sequence: s.sequence,
            isDefault: s.isDefault ?? false,
            description: s.description || '',
            spaceId,
          },
        }),
      ),
    );
    return normalizedStates;
  }

  async countWorkItemsByState(
    spaceId: string,
  ): Promise<Record<string, number>> {
    const counts = await this.prismaService.workItem.groupBy({
      by: ['stateId'],
      where: {
        spaceId,
        deletedAt: null,
        archivedAt: null,
      },
      _count: {
        id: true,
      },
    });

    const result: Record<string, number> = {};
    for (const item of counts) {
      result[item.stateId] = item._count.id;
    }
    return result;
  }

  async countWorkItemsInState(
    spaceId: string,
    stateId: string,
  ): Promise<number> {
    return this.prismaService.workItem.count({
      where: {
        spaceId,
        stateId,
        deletedAt: null,
      },
    });
  }

  async migrateWorkItemsToState(
    spaceId: string,
    fromStateId: string,
    toStateId: string,
    isToCompleted: boolean,
  ): Promise<number> {
    const result = await this.prismaService.workItem.updateMany({
      where: {
        spaceId,
        stateId: fromStateId,
        deletedAt: null,
      },
      data: {
        stateId: toStateId,
        completed: isToCompleted,
      },
    });
    return result.count;
  }

  async deleteStateWithWorkItemMigration(
    spaceId: string,
    deletedStateId: string,
    fallbackStateId: string,
    updatedStates: WorkItemState[],
    isFallbackCompleted: boolean,
  ): Promise<void> {
    await this.prismaService.$transaction(async (transaction) => {
      // 1. Migrate ALL work items referencing this state (including soft-deleted/archived)
      // so Postgres ON DELETE RESTRICT never fails when removing the state record.
      if (deletedStateId !== fallbackStateId) {
        await transaction.workItem.updateMany({
          where: {
            spaceId,
            stateId: deletedStateId,
          },
          data: {
            stateId: fallbackStateId,
            completed: isFallbackCompleted,
          },
        });
      }

      // 2. Delete state record directly from work_item_states
      await transaction.workItemState.deleteMany({
        where: {
          id: deletedStateId,
          spaceId,
        },
      });

      // 3. Update sequences of remaining states concurrently inside the transaction
      if (updatedStates.length > 0) {
        await Promise.all(
          updatedStates.map((state) =>
            transaction.workItemState.updateMany({
              where: { id: state.id, spaceId },
              data: {
                sequence: state.sequence,
                isDefault: state.isDefault,
              },
            }),
          ),
        );
      }
    });
  }

  async resetProjectToDefaultStates(spaceId: string): Promise<WorkItemState[]> {
    return this.prismaService.$transaction(async (tx) => {
      const existingStates = await tx.workItemState.findMany({
        where: { spaceId },
        select: { id: true, name: true, group: true },
      });

      // Temporarily rename existing states to avoid (spaceId, name) unique constraint
      // conflicts while inserting the freshly generated default states.
      for (const oldState of existingStates) {
        await tx.workItemState.update({
          where: { id: oldState.id },
          data: {
            name: `__reset_${oldState.id.slice(0, 8)}_${oldState.name}`.slice(
              0,
              100,
            ),
          },
        });
      }

      const newStates: WorkItemState[] = DEFAULT_WORK_ITEM_STATES.map((s) => ({
        ...s,
        id: randomUUID(),
      }));

      await tx.workItemState.createMany({
        data: newStates.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
          icon: s.icon || getStateDefaultIcon(s.group),
          group: s.group,
          sequence: s.sequence,
          isDefault: s.isDefault ?? false,
          description: s.description || '',
          spaceId,
        })),
      });

      const defaultTarget = newStates.find((s) => s.isDefault) || newStates[0];

      for (const oldState of existingStates) {
        const matched =
          newStates.find((ns) => ns.group === oldState.group) || defaultTarget;
        await tx.workItem.updateMany({
          where: { spaceId, stateId: oldState.id },
          data: {
            stateId: matched.id,
            completed: matched.group === 'completed',
          },
        });
      }

      if (existingStates.length > 0) {
        await tx.workItemState.deleteMany({
          where: {
            spaceId,
            id: { in: existingStates.map((s) => s.id) },
          },
        });
      }

      return newStates;
    });
  }
}

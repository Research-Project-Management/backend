import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '@/core';
import { Prisma, WorkItem } from '@prisma/client';
import {
  WorkItemWithRelations,
  WorkItemFilterOptions,
  WorkItemAttachments,
} from './types/core.types';
import {
  buildWorkItemIdOrIdentifierWhere,
  resolveCanonicalProjectId as resolveSharedProjectId,
} from '@/modules/project/work-item/common/types/shared.types';
import {
  saveInitialAttachments,
  syncAttachments,
} from './utils/attachment.util';
import { SyncHandler } from './handlers/sync.handler';
import {
  BASE_WORK_ITEM_INCLUDE,
  WorkItemCreatePayload,
  WorkItemUpdatePayload,
  executeCreateWorkItemTx,
  executeUpdateWorkItemTx,
  hydrateWorkItemAttachmentsBatch,
  mapWorkItemRelationRecord,
  queryAssigneeWorkItemsList,
  queryProjectWithStatesRecord,
  queryProjectWorkItemsList,
} from './repositories/core-crud.helper';
import {
  bulkAssignWorkItemLabelTx,
  bulkDeleteWorkItemsTx,
  bulkUnassignWorkItemLabelTx,
  bulkUpdateWorkItemsTx,
  findWorkItemsByIdsQuery,
  queryOverdueCount,
  queryStateGroupCounts,
  updateWorkItemsRankTx,
} from './repositories/core-bulk.helper';
import {
  allocateNextProjectSequence,
  filterAllowedProjectMembers,
  findProjectLabelsByIdsQuery,
  findProjectMilestoneByIdQuery,
  findProjectStateByIdQuery,
  queryMaxSequence,
  queryProjectMemberRole,
  queryProjectPrefix,
  seedProjectDefaultStatesTx,
  syncProjectSequenceValue,
} from './repositories/core-project.helper';

export { BASE_WORK_ITEM_INCLUDE };
export type { WorkItemCreatePayload, WorkItemUpdatePayload };

@Injectable()
export class CoreRepository {
  constructor(
    private readonly prismaService: PrismaService,
    @Optional() private readonly syncHandler: SyncHandler = new SyncHandler(),
  ) {}

  private async executeTx<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (typeof this.prismaService.$transaction === 'function') {
      return this.prismaService.$transaction(fn);
    }
    return fn(this.prismaService);
  }

  private async resolveCanonicalProjectId(
    projectId: string,
  ): Promise<string | null> {
    return resolveSharedProjectId(this.prismaService, projectId);
  }

  async findProjectWorkItems(
    projectId: string,
    filter?: string | WorkItemFilterOptions,
  ): Promise<WorkItemWithRelations[]> {
    return queryProjectWorkItemsList(
      this.prismaService,
      (id) => this.resolveCanonicalProjectId(id),
      projectId,
      filter,
    );
  }

  async findWorkItemsByAssignee(
    userId: string,
    projectId?: string,
    take?: number,
    skip?: number,
  ): Promise<WorkItemWithRelations[]> {
    return queryAssigneeWorkItemsList(
      this.prismaService,
      (id) => this.resolveCanonicalProjectId(id),
      userId,
      projectId,
      take,
      skip,
    );
  }

  async findProjectWithStates(projectId: string, ownerUserId?: string) {
    return queryProjectWithStatesRecord(
      this.prismaService,
      projectId,
      ownerUserId,
    );
  }

  async findWorkItemById(
    workItemId: string,
  ): Promise<WorkItemWithRelations | null> {
    const rawItem = await this.prismaService.workItem.findFirst({
      where: buildWorkItemIdOrIdentifierWhere(workItemId),
      include: BASE_WORK_ITEM_INCLUDE,
    });
    if (!rawItem) return null;

    const item = mapWorkItemRelationRecord(rawItem);
    await hydrateWorkItemAttachmentsBatch(this.prismaService, [item]);
    return item;
  }

  async findWorkItemParentNode(workItemId: string): Promise<{
    id: string;
    parentWorkItemId: string | null;
    spaceId: string;
  } | null> {
    return this.prismaService.workItem.findFirst({
      where: buildWorkItemIdOrIdentifierWhere(workItemId),
      select: {
        id: true,
        parentWorkItemId: true,
        spaceId: true,
      },
    });
  }

  async countStateWorkItems(
    spaceId: string,
    columnId: string,
  ): Promise<number> {
    return this.prismaService.workItem.count({
      where: {
        spaceId,
        stateId: columnId,
        deletedAt: null,
        archivedAt: null,
      },
    });
  }

  async countProjectWorkItems(spaceId: string): Promise<number> {
    return this.prismaService.workItem.count({
      where: { spaceId, deletedAt: null, archivedAt: null },
    });
  }

  async createWorkItem(
    data: WorkItemCreatePayload,
  ): Promise<WorkItemWithRelations> {
    return executeCreateWorkItemTx(
      (fn) => this.executeTx(fn),
      this.syncHandler,
      data,
    );
  }

  async updateWorkItem(
    workItemId: string,
    data: WorkItemUpdatePayload,
  ): Promise<WorkItemWithRelations> {
    return executeUpdateWorkItemTx(
      (fn) => this.executeTx(fn),
      this.syncHandler,
      workItemId,
      data,
    );
  }

  async softDeleteWorkItem(workItemId: string): Promise<WorkItem> {
    const now = new Date();
    return this.prismaService.$transaction(async (tx) => {
      await tx.workItem.updateMany({
        where: { parentWorkItemId: workItemId, deletedAt: null },
        data: { parentWorkItemId: null },
      });
      return tx.workItem.update({
        where: { id: workItemId },
        data: { deletedAt: now },
      });
    });
  }

  async findStateWorkItemsForRank(
    spaceId: string,
    columnId: string,
  ): Promise<
    Array<{
      id: string;
      stateId: string;
      columnId: string;
      rank: number;
      completed: boolean;
    }>
  > {
    const items = await this.prismaService.workItem.findMany({
      where: {
        spaceId,
        stateId: columnId,
        deletedAt: null,
        archivedAt: null,
      },
      select: {
        id: true,
        stateId: true,
        rank: true,
        state: { select: { group: true } },
      },
      orderBy: { rank: 'asc' },
    });
    return items.map((item) => ({
      id: item.id,
      stateId: item.stateId,
      rank: item.rank,
      completed: item.state.group === 'completed',
      columnId: item.stateId,
    }));
  }

  async bulkAssignLabel(
    workItemIds: string[],
    labelId: string,
  ): Promise<number> {
    return bulkAssignWorkItemLabelTx(this.prismaService, workItemIds, labelId);
  }

  async bulkUnassignLabel(
    workItemIds: string[],
    labelId: string,
  ): Promise<number> {
    return bulkUnassignWorkItemLabelTx(
      this.prismaService,
      workItemIds,
      labelId,
    );
  }

  async findStateWorkItems(
    spaceId: string,
    columnId: string,
  ): Promise<Array<WorkItem & { columnId: string; authorId: string }>> {
    const items = await this.prismaService.workItem.findMany({
      where: {
        spaceId,
        stateId: columnId,
        deletedAt: null,
        archivedAt: null,
      },
      orderBy: { rank: 'asc' },
    });
    return items.map((item) => ({
      ...item,
      columnId: item.stateId,
      authorId: item.createdById,
    }));
  }

  async updateWorkItemsRank(
    updates: Array<{
      id: string;
      rank: number;
      columnId?: string;
      completed?: boolean;
    }>,
  ): Promise<WorkItem[]> {
    return updateWorkItemsRankTx(this.prismaService, updates);
  }

  async findWorkItemsByIds(
    workItemIds: string[],
  ): Promise<
    Array<WorkItem & { columnId: string; authorId: string; labels: string[] }>
  > {
    return findWorkItemsByIdsQuery(this.prismaService, workItemIds);
  }

  async bulkUpdateWorkItems(
    projectId: string,
    workItemIds: string[],
    data: Prisma.WorkItemUpdateManyMutationInput & {
      assigneeId?: string | null;
      columnId?: string;
      labels?: string[];
    },
  ) {
    return bulkUpdateWorkItemsTx(
      this.prismaService,
      this.syncHandler,
      projectId,
      workItemIds,
      data,
    );
  }

  async bulkDeleteWorkItems(projectId: string, workItemIds: string[]) {
    return bulkDeleteWorkItemsTx(this.prismaService, projectId, workItemIds);
  }

  async findProjectMemberRole(
    projectId: string,
    userId: string,
  ): Promise<string | null> {
    return queryProjectMemberRole(this.prismaService, projectId, userId);
  }

  async saveInitialAttachments(
    workItemId: string,
    projectId: string,
    authorId: string,
    attachments: WorkItemAttachments | Record<string, unknown>,
  ): Promise<void> {
    return saveInitialAttachments(
      this.prismaService,
      workItemId,
      projectId,
      authorId,
      attachments,
    );
  }

  async syncAttachments(
    workItemId: string,
    projectId: string,
    authorId?: string,
    attachments?: WorkItemAttachments | Record<string, unknown>,
  ): Promise<void> {
    return this.executeTx((tx) =>
      syncAttachments(tx, workItemId, projectId, authorId, attachments),
    );
  }

  async disconnectParentWorkItem(
    workItemId: string,
  ): Promise<WorkItemWithRelations> {
    const rawUpdated = await this.prismaService.workItem.update({
      where: { id: workItemId },
      data: { parentWorkItemId: null },
      include: BASE_WORK_ITEM_INCLUDE,
    });
    return mapWorkItemRelationRecord(rawUpdated);
  }

  async findLabelsByIds(
    projectId: string | string[],
    labelIds: string[],
  ): Promise<Array<{ id: string; name: string; color: string }>> {
    return findProjectLabelsByIdsQuery(this.prismaService, projectId, labelIds);
  }

  async findStateById(stateId: string, projectId?: string) {
    return findProjectStateByIdQuery(this.prismaService, stateId, projectId);
  }

  async findMilestoneById(milestoneId: string, projectId: string) {
    return findProjectMilestoneByIdQuery(
      this.prismaService,
      milestoneId,
      projectId,
    );
  }

  async getStateGroupCounts(
    projectId: string,
  ): Promise<Record<string, number>> {
    return queryStateGroupCounts(this.prismaService, projectId);
  }

  async getOverdueCount(projectId: string): Promise<number> {
    return queryOverdueCount(this.prismaService, projectId);
  }

  async isProjectMember(projectId: string, userId: string): Promise<boolean> {
    const role = await this.findProjectMemberRole(projectId, userId);
    return role !== null;
  }

  async filterProjectMembers(
    projectId: string,
    userIds: string[],
  ): Promise<string[]> {
    return filterAllowedProjectMembers(this.prismaService, projectId, userIds);
  }

  async findProjectPrefix(projectId: string): Promise<string> {
    return queryProjectPrefix(this.prismaService, projectId);
  }

  async getMaxSequence(projectId: string): Promise<number> {
    return queryMaxSequence(this.prismaService, projectId);
  }

  async syncProjectSequence(
    projectId: string,
    sequence: number,
  ): Promise<void> {
    return syncProjectSequenceValue(this.prismaService, projectId, sequence);
  }

  async allocateNextSequence(projectId: string): Promise<number> {
    return allocateNextProjectSequence(
      this.prismaService,
      (fn) => this.executeTx(fn),
      projectId,
    );
  }

  async findStateWithGroup(stateId: string) {
    return this.prismaService.workItemState.findUnique({
      where: { id: stateId },
      select: { group: true, name: true },
    });
  }

  async findProjectStates(spaceId: string) {
    return this.prismaService.workItemState.findMany({
      where: { spaceId },
      orderBy: { sequence: 'asc' },
    });
  }

  async seedDefaultStates(projectId: string) {
    return seedProjectDefaultStatesTx(this.prismaService, projectId);
  }

  async findTransitionApprovalRule(
    spaceId: string,
    fromStateId: string,
    toStateId: string,
  ) {
    return this.prismaService.transitionApprovalRule.findUnique({
      where: {
        spaceId_fromStateId_toStateId: { spaceId, fromStateId, toStateId },
      },
    });
  }

  async findPendingApprovalRequest(workItemId: string, ruleId: string) {
    return this.prismaService.workItemApprovalRequest.findFirst({
      where: { workItemId, ruleId, status: 'pending' },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createApprovalRequest(data: {
    workItemId: string;
    ruleId: string;
    fromStateId: string;
    toStateId: string;
    requestedById: string;
  }) {
    return this.prismaService.workItemApprovalRequest.create({
      data,
      include: {
        fromState: { select: { id: true, name: true } },
        toState: { select: { id: true, name: true } },
      },
    });
  }
}

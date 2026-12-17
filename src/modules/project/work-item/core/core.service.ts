import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisCacheService, isUuid } from '@/core';
import { CoreRepository } from './core.repository';
import { IdHandler } from './handlers/id.handler';
import { RankHandler } from './handlers/rank.handler';
import { CloneHandler } from './handlers/clone.handler';
import { EventHandler } from './handlers/event.handler';
import { BulkHandler } from './handlers/bulk.handler';
import {
  CreateWorkItemDto,
  UpdateWorkItemDto,
  QueryWorkItemDto,
  BulkUpdateWorkItemDto,
  BulkDeleteWorkItemDto,
  ReorderWorkItemDto,
} from './dto/core.dto';
import { formatWorkItem } from './utils/core.util';
import type { WorkItemResponse } from './types/core.types';
import {
  resolveStateAndCompletionTransition,
  type StateMinimalDescriptor,
} from '@/modules/project/work-item/state/utils/state.util';
import { invalidateWorkItemCache } from '@/modules/project/work-item/common/constants/redis.constant';
import { Role } from '@/modules/identity/authz';
import { assertCanModifyWorkItem } from './helpers/work-item-access.policy';
import type { CoreServiceHelperDeps } from './helpers/core.helper-types';
import {
  executeCreateWorkItem,
  executeDuplicateWorkItem,
  executeUpdateWorkItem,
} from './helpers/core-mutation.helper';
import {
  executeGetProjectWorkItems,
  executeGetUserWorkItems,
  executeGetWorkItemById,
  executeReorderWorkItem,
} from './helpers/core-query.helper';

@Injectable()
export class CoreService {
  private readonly bulkHandler: BulkHandler;
  private readonly inflightProjectQueries = new Map<
    string,
    Promise<WorkItemResponse[]>
  >();

  constructor(
    private readonly coreRepository: CoreRepository,
    private readonly idHandler: IdHandler,
    private readonly rankHandler: RankHandler,
    private readonly cloneHandler: CloneHandler,
    private readonly eventHandler: EventHandler,
    @Optional() bulkHandler?: BulkHandler,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
  ) {
    this.bulkHandler =
      bulkHandler ||
      new BulkHandler(this.coreRepository, this.eventHandler, this.cache);
  }

  private buildDeps(): CoreServiceHelperDeps {
    return {
      coreRepository: this.coreRepository,
      idHandler: this.idHandler,
      rankHandler: this.rankHandler,
      cloneHandler: this.cloneHandler,
      eventHandler: this.eventHandler,
      eventEmitter: this.eventEmitter,
      cache: this.cache,
      inflightProjectQueries: this.inflightProjectQueries,
      invalidateCache: (projectId, workItemId) =>
        this.invalidateCache(projectId, workItemId),
      resolveValidAssignees: (projectId, rawIds) =>
        this.resolveValidAssignees(projectId, rawIds),
      resolveStateAndCompletion: (options) =>
        this.resolveStateAndCompletion(options),
      buildLabelLookup: (projectId, labelIds) =>
        this.buildLabelLookup(projectId, labelIds),
      resolveLabelTokensToNames: (projectId, rawLabels) =>
        this.resolveLabelTokensToNames(projectId, rawLabels),
    };
  }

  private async invalidateCache(projectId: string, workItemId?: string) {
    await invalidateWorkItemCache(this.cache, { projectId, workItemId });
  }

  private async resolveValidAssignees(
    projectId: string,
    rawIds: string[],
  ): Promise<string[]> {
    if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
    const uniqueRawIds = Array.from(new Set(rawIds));
    if (typeof this.coreRepository.filterProjectMembers === 'function') {
      return this.coreRepository.filterProjectMembers(projectId, uniqueRawIds);
    }
    const checked = await Promise.all(
      uniqueRawIds.map(async (uid) => {
        if (!isUuid(uid)) return null;
        const isMember = await this.coreRepository.isProjectMember(
          projectId,
          uid,
        );
        return isMember ? uid : null;
      }),
    );
    return checked.filter(Boolean) as string[];
  }

  private async resolveStateAndCompletion(options: {
    projectId: string;
    states?: StateMinimalDescriptor[];
    columnId?: string;
    completed?: boolean;
    isCreate: boolean;
    existingStateGroup?: string;
    existingColumnId?: string;
    existingCompleted?: boolean;
  }): Promise<{ columnId?: string; isCompleted?: boolean }> {
    return resolveStateAndCompletionTransition({
      ...options,
      findStateById: (stateId, projId) =>
        this.coreRepository.findStateById(stateId, projId),
      loadProjectStates: async (projId) => {
        const rawProject =
          await this.coreRepository.findProjectWithStates(projId);
        return rawProject?.states;
      },
    });
  }

  private async buildLabelLookup(
    projectId: string | string[],
    labelIds: string[],
  ): Promise<Map<string, { name: string; color: string }>> {
    const lookup = new Map<string, { name: string; color: string }>();
    if (!labelIds.length) return lookup;
    const labels = await this.coreRepository.findLabelsByIds(
      projectId,
      labelIds,
    );
    for (const l of labels) {
      lookup.set(l.id, { name: l.name, color: l.color });
      lookup.set(l.name, { name: l.name, color: l.color });
    }
    return lookup;
  }

  private async resolveLabelTokensToNames(
    projectId: string,
    rawLabels: string[],
  ): Promise<string[]> {
    const unique = Array.from(new Set(rawLabels.filter(Boolean)));
    if (unique.length === 0) return [];
    const hasUuid = unique.some((l) => isUuid(l));
    if (!hasUuid || typeof this.coreRepository.findLabelsByIds !== 'function') {
      return unique;
    }
    try {
      const lookup = await this.buildLabelLookup(projectId, unique);
      return Array.from(
        new Set(unique.map((token) => lookup.get(token)?.name || token)),
      );
    } catch (_err) {
      // Fallback to raw label tokens if label repository lookup fails
      return unique;
    }
  }

  async getProjectWorkItems(projectId: string, filter?: QueryWorkItemDto) {
    return executeGetProjectWorkItems(this.buildDeps(), projectId, filter);
  }

  async getUserWorkItems(userId: string, query?: QueryWorkItemDto) {
    return executeGetUserWorkItems(this.buildDeps(), userId, query);
  }

  async getWorkItemById(workItemId: string) {
    return executeGetWorkItemById(this.buildDeps(), workItemId);
  }

  async createWorkItem(
    projectId: string,
    authorId: string,
    createWorkItemDto: CreateWorkItemDto,
  ) {
    return executeCreateWorkItem(
      this.buildDeps(),
      projectId,
      authorId,
      createWorkItemDto,
    );
  }

  async createChildWorkItem(
    parentWorkItemId: string,
    authorId: string,
    createWorkItemDto: CreateWorkItemDto,
  ) {
    const parent = await this.coreRepository.findWorkItemById(parentWorkItemId);
    if (!parent) throw new NotFoundException('Parent work item not found');

    return this.createWorkItem(parent.spaceId, authorId, {
      ...createWorkItemDto,
      parentWorkItemId: parent.id,
    });
  }

  async updateWorkItem(
    workItemId: string,
    updateWorkItemDto: UpdateWorkItemDto,
    userId?: string,
  ) {
    return executeUpdateWorkItem(
      this.buildDeps(),
      workItemId,
      updateWorkItemDto,
      userId,
    );
  }

  async deleteWorkItem(workItemId: string, userId?: string) {
    const item = await this.coreRepository.findWorkItemById(workItemId);
    if (!item) throw new NotFoundException('WorkItem not found');

    if (
      userId &&
      typeof this.coreRepository.findProjectMemberRole === 'function'
    ) {
      const memberRole = await this.coreRepository.findProjectMemberRole(
        item.spaceId,
        userId,
      );
      if (!memberRole) {
        throw new ForbiddenException('Access denied to delete this work item');
      }
      assertCanModifyWorkItem(
        { userId, role: memberRole as Role },
        { id: item.id, createdById: item.createdById },
        'delete',
      );
    }

    await this.coreRepository.softDeleteWorkItem(item.id);
    await this.invalidateCache(item.spaceId, item.id);
    if (item.parentWorkItemId) {
      await this.invalidateCache(item.spaceId, item.parentWorkItemId);
    }
    this.eventHandler.emitWorkItemDeleted({
      workItemId: item.id,
      actorId: userId,
      projectId: item.spaceId,
    });
    return { message: 'WorkItem deleted successfully' };
  }

  async reorderWorkItem(
    workItemId: string,
    reorderDto: ReorderWorkItemDto,
    userId?: string,
  ) {
    return executeReorderWorkItem(
      this.buildDeps(),
      workItemId,
      reorderDto,
      userId,
    );
  }

  async bulkUpdate(
    projectId: string,
    bulkUpdateWorkItemDto: BulkUpdateWorkItemDto,
    userId?: string,
  ) {
    const targetStateId = bulkUpdateWorkItemDto.data.columnId;
    const requestedIds =
      bulkUpdateWorkItemDto.workItemIds || bulkUpdateWorkItemDto.ids || [];
    if (userId && targetStateId && requestedIds.length > 0) {
      const items = await this.coreRepository.findWorkItemsByIds(requestedIds);
      const approvalRequests = [];
      for (const item of items) {
        if (item.columnId === targetStateId) continue;
        const rule = await this.coreRepository.findTransitionApprovalRule(
          item.spaceId,
          item.columnId,
          targetStateId,
        );
        if (!rule?.enabled) continue;
        const pending = await this.coreRepository.findPendingApprovalRequest(
          item.id,
          rule.id,
        );
        const request =
          pending ||
          (await this.coreRepository.createApprovalRequest({
            workItemId: item.id,
            ruleId: rule.id,
            fromStateId: item.columnId,
            toStateId: targetStateId,
            requestedById: userId,
          }));
        approvalRequests.push(request);
      }
      if (approvalRequests.length > 0) {
        return { requiresApproval: true, approvalRequests, count: 0 };
      }
    }
    return this.bulkHandler.bulkUpdate(
      projectId,
      bulkUpdateWorkItemDto,
      userId,
      (projId) => this.invalidateCache(projId),
    );
  }

  async bulkDelete(
    projectId: string,
    bulkDeleteWorkItemDto: BulkDeleteWorkItemDto,
    userId?: string,
  ) {
    return this.bulkHandler.bulkDelete(
      projectId,
      bulkDeleteWorkItemDto,
      userId,
      (projId) => this.invalidateCache(projId),
    );
  }

  async duplicateWorkItem(
    workItemId: string,
    userId: string,
    destinationProjectId?: string,
  ) {
    return executeDuplicateWorkItem(
      this.buildDeps(),
      workItemId,
      userId,
      destinationProjectId,
    );
  }

  async convertToRootWorkItem(workItemId: string) {
    const item = await this.coreRepository.findWorkItemById(workItemId);
    if (!item) throw new NotFoundException('WorkItem not found');

    const updated = await this.coreRepository.disconnectParentWorkItem(item.id);

    await this.invalidateCache(item.spaceId, item.id);
    if (item.parentWorkItemId) {
      await this.invalidateCache(item.spaceId, item.parentWorkItemId);
    }
    const formatted = formatWorkItem(updated);
    return {
      message: 'WorkItem converted to root work item successfully',
      workItem: formatted,
    };
  }
}

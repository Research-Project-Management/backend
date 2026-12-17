import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUuid } from '@/core';
import { toPrismaInputJson } from '@/modules/project/work-item/common/types/shared.types';
import type { CoreRepository } from '../core.repository';
import { CreateWorkItemDto, UpdateWorkItemDto } from '../dto/core.dto';
import {
  formatWorkItem,
  mapPriority,
  validateHierarchyCycle,
} from '../utils/core.util';
import type { CoreServiceHelperDeps } from './core.helper-types';
import { assertCanModifyWorkItem } from './work-item-access.policy';
import { Role } from '@/modules/identity/authz';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
export async function executeCreateWorkItem(
  deps: CoreServiceHelperDeps,
  projectId: string,
  authorId: string,
  createWorkItemDto: CreateWorkItemDto,
) {
  const rawProject = await deps.coreRepository.findProjectWithStates(
    projectId,
    authorId,
  );
  if (!rawProject) throw new NotFoundException('Project not found');

  if (
    (!rawProject.states || rawProject.states.length === 0) &&
    typeof deps.coreRepository.seedDefaultStates === 'function'
  ) {
    rawProject.states = await deps.coreRepository.seedDefaultStates(
      rawProject.id,
    );
  }

  const { columnId: resolvedCol, isCompleted } =
    await deps.resolveStateAndCompletion({
      projectId: rawProject.id,
      states: rawProject.states,
      columnId: createWorkItemDto.columnId,
      completed: createWorkItemDto.completed,
      isCreate: true,
    });
  const targetColumn = resolvedCol || rawProject.states?.[0]?.id || 'backlog';

  const columnCount = await deps.coreRepository.countStateWorkItems(
    rawProject.id,
    targetColumn,
  );

  let validMilestoneId: string | null = null;
  if (createWorkItemDto.milestoneId) {
    if (!isUuid(createWorkItemDto.milestoneId)) {
      throw new BadRequestException('Invalid milestoneId UUID');
    }
    if (typeof deps.coreRepository.findMilestoneById === 'function') {
      const milestone = await deps.coreRepository.findMilestoneById(
        createWorkItemDto.milestoneId,
        rawProject.id,
      );
      if (!milestone) {
        throw new BadRequestException(
          'Invalid milestoneId: milestone does not belong to this project',
        );
      }
    }
    validMilestoneId = createWorkItemDto.milestoneId;
  }

  const parentId =
    createWorkItemDto.parentWorkItemId ?? createWorkItemDto.parentId;
  let validParentId: string | null = null;
  if (parentId && isUuid(parentId)) {
    const parentItem = await deps.coreRepository.findWorkItemById(parentId);
    if (parentItem && parentItem.spaceId === rawProject.id) {
      validParentId = parentItem.id;
    }
  }

  const rawAssigneeIds = Array.isArray(createWorkItemDto.assigneeIds)
    ? createWorkItemDto.assigneeIds
    : createWorkItemDto.assigneeId
      ? [createWorkItemDto.assigneeId]
      : [];
  const validAssigneeIds = await deps.resolveValidAssignees(
    rawProject.id,
    rawAssigneeIds,
  );
  const validAssigneeId = validAssigneeIds[0] || null;

  const rawCreateLabels = [
    ...(Array.isArray(createWorkItemDto.labels)
      ? createWorkItemDto.labels
      : []),
    ...(Array.isArray(createWorkItemDto.labelIds)
      ? createWorkItemDto.labelIds
      : []),
  ]
    .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
    .map((l) => l.trim());
  const resolvedCreateLabels = await deps.resolveLabelTokensToNames(
    rawProject.id,
    rawCreateLabels,
  );

  let workItem!: Awaited<ReturnType<CoreRepository['createWorkItem']>>;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { identifier, sequenceNumber } = await deps.idHandler.nextIdentifier(
      rawProject.id,
    );
    try {
      workItem = await deps.coreRepository.createWorkItem({
        title: createWorkItemDto.title,
        content:
          createWorkItemDto.content || createWorkItemDto.description || '',
        rank: createWorkItemDto.rank ?? (columnCount + 1) * 1000,
        priority: mapPriority(createWorkItemDto.priority),
        identifier,
        sequenceNumber,
        labels: resolvedCreateLabels,
        completed: Boolean(isCompleted),
        relations:
          createWorkItemDto.relations !== undefined
            ? (toPrismaInputJson(createWorkItemDto.relations) ?? [])
            : [],
        startDate: createWorkItemDto.startDate
          ? new Date(createWorkItemDto.startDate)
          : null,
        dueDate: createWorkItemDto.dueDate
          ? new Date(createWorkItemDto.dueDate)
          : null,
        timeSpent: createWorkItemDto.timeSpent || 0,
        assigneeIds: validAssigneeIds,
        space: { connect: { id: rawProject.id } },
        author: { connect: { id: authorId } },
        ...(targetColumn ? { state: { connect: { id: targetColumn } } } : {}),
        ...(validAssigneeId
          ? { assignee: { connect: { id: validAssigneeId } } }
          : {}),
        ...(validParentId
          ? { parentWorkItem: { connect: { id: validParentId } } }
          : {}),
        ...(validMilestoneId
          ? { milestone: { connect: { id: validMilestoneId } } }
          : {}),
      });
      break;
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code !== 'P2002' || attempt === 2) throw err;
      await deps.idHandler.resetSequenceCache?.(rawProject.id);
    }
  }

  if (createWorkItemDto.attachments) {
    await deps.coreRepository.saveInitialAttachments(
      workItem.id,
      projectId,
      authorId,
      createWorkItemDto.attachments,
    );
  }

  await deps.invalidateCache(projectId, workItem.id);
  if (validParentId) {
    await deps.invalidateCache(projectId, validParentId);
  }
  deps.eventHandler.emitWorkItemCreated({
    workItemId: workItem.id,
    actorId: authorId,
    projectId,
    columnId: targetColumn,
    title: workItem.title,
    identifier: workItem.identifier,
    sequenceNumber: workItem.sequenceNumber,
  });
  const labelLookup = await deps.buildLabelLookup(
    workItem.spaceId,
    workItem.labels || [],
  );
  const formatted = formatWorkItem(
    {
      ...workItem,
      ...(createWorkItemDto.attachments
        ? { attachments: createWorkItemDto.attachments }
        : {}),
    },
    labelLookup,
  );
  return { workItem: formatted };
}

export async function executeUpdateWorkItem(
  deps: CoreServiceHelperDeps,
  workItemId: string,
  updateWorkItemDto: UpdateWorkItemDto,
  userId?: string,
) {
  const existing = await deps.coreRepository.findWorkItemById(workItemId);
  if (!existing) throw new NotFoundException('WorkItem not found');

  if (
    userId &&
    typeof deps.coreRepository.findProjectMemberRole === 'function'
  ) {
    const memberRole = await deps.coreRepository.findProjectMemberRole(
      existing.spaceId,
      userId,
    );
    if (!memberRole) {
      throw new ForbiddenException('Access denied to update this work item');
    }
    assertCanModifyWorkItem(
      { userId, role: memberRole as Role },
      { id: existing.id, createdById: existing.createdById },
      'update',
    );
  }

  if (updateWorkItemDto.expectedUpdatedAt) {
    const expectedTime = new Date(
      updateWorkItemDto.expectedUpdatedAt,
    ).getTime();
    const actualTime = new Date(existing.updatedAt).getTime();
    if (
      !isNaN(expectedTime) &&
      !isNaN(actualTime) &&
      Math.abs(actualTime - expectedTime) > 1000
    ) {
      throw new ConflictException(
        'WorkItem has been modified by another user. Please refresh and try again.',
      );
    }
  }

  const parentId =
    updateWorkItemDto.parentWorkItemId !== undefined
      ? updateWorkItemDto.parentWorkItemId
      : updateWorkItemDto.parentId;

  const { columnId: targetColumnId, isCompleted: targetIsCompleted } =
    await deps.resolveStateAndCompletion({
      projectId: existing.spaceId,
      columnId: updateWorkItemDto.columnId,
      completed: updateWorkItemDto.completed,
      isCreate: false,
      existingStateGroup: existing.state?.group,
      existingColumnId: existing.columnId,
      existingCompleted: existing.completed,
    });

  if (
    userId &&
    targetColumnId &&
    targetColumnId !== existing.columnId &&
    typeof deps.coreRepository.findTransitionApprovalRule === 'function'
  ) {
    const rule = await deps.coreRepository.findTransitionApprovalRule(
      existing.spaceId,
      existing.columnId,
      targetColumnId,
    );
    if (rule?.enabled) {
      const pending =
        typeof deps.coreRepository.findPendingApprovalRequest === 'function'
          ? await deps.coreRepository.findPendingApprovalRequest(
              existing.id,
              rule.id,
            )
          : null;
      const approvalRequest =
        pending ||
        (typeof deps.coreRepository.createApprovalRequest === 'function'
          ? await deps.coreRepository.createApprovalRequest({
              workItemId: existing.id,
              ruleId: rule.id,
              fromStateId: existing.columnId,
              toStateId: targetColumnId,
              requestedById: userId,
            })
          : null);

      if (approvalRequest && !pending) {
        deps.eventEmitter?.emit(
          'activity.event',
          new DomainActivityEvent({
            entityType: 'work_item',
            entityId: existing.id,
            actorId: userId,
            spaceId: existing.spaceId,
            projectId: existing.spaceId,
            verb: 'approval_submitted',
            field: 'approval',
            oldValue: existing.columnId,
            newValue: targetColumnId,
          }),
        );
      }

      return {
        requiresApproval: true,
        approvalRequest,
        workItem: formatWorkItem(existing),
      };
    }
  }

  let assigneeUpdate: Prisma.WorkItemUpdateInput['assignee'] | undefined;
  let validAssigneeIds: string[] | undefined;

  if (updateWorkItemDto.assigneeIds !== undefined) {
    validAssigneeIds = Array.isArray(updateWorkItemDto.assigneeIds)
      ? await deps.resolveValidAssignees(
          existing.spaceId,
          updateWorkItemDto.assigneeIds,
        )
      : [];
    if (updateWorkItemDto.assigneeId === undefined) {
      const primaryId = validAssigneeIds[0] ?? null;
      assigneeUpdate = primaryId
        ? { connect: { id: primaryId } }
        : { disconnect: true };
    }
  }

  if (updateWorkItemDto.assigneeId !== undefined) {
    if (!updateWorkItemDto.assigneeId) {
      assigneeUpdate = { disconnect: true };
      if (validAssigneeIds === undefined) {
        validAssigneeIds = [];
      }
    } else if (isUuid(updateWorkItemDto.assigneeId)) {
      const isMember = await deps.coreRepository.isProjectMember(
        existing.spaceId,
        updateWorkItemDto.assigneeId,
      );
      assigneeUpdate = isMember
        ? { connect: { id: updateWorkItemDto.assigneeId } }
        : { disconnect: true };
      if (validAssigneeIds === undefined) {
        validAssigneeIds = isMember ? [updateWorkItemDto.assigneeId] : [];
      } else if (
        isMember &&
        !validAssigneeIds.includes(updateWorkItemDto.assigneeId)
      ) {
        validAssigneeIds = [updateWorkItemDto.assigneeId, ...validAssigneeIds];
      }
    }
  }

  let resolvedUpdateLabels: string[] | undefined;
  if (
    updateWorkItemDto.labels !== undefined ||
    updateWorkItemDto.labelIds !== undefined
  ) {
    const rawUpdateLabels = [
      ...(Array.isArray(updateWorkItemDto.labels)
        ? updateWorkItemDto.labels
        : []),
      ...(Array.isArray(updateWorkItemDto.labelIds)
        ? updateWorkItemDto.labelIds
        : []),
    ]
      .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
      .map((l) => l.trim());
    resolvedUpdateLabels = await deps.resolveLabelTokensToNames(
      existing.spaceId,
      rawUpdateLabels,
    );
  }

  let parentUpdate: Prisma.WorkItemUpdateInput['parentWorkItem'] | undefined;
  let resolvedNewParentId: string | null = null;
  if (parentId !== undefined) {
    if (!parentId) {
      parentUpdate = { disconnect: true };
    } else if (parentId === workItemId || parentId === existing.id) {
      throw new BadRequestException(
        'A work item cannot be set as its own parent',
      );
    } else {
      const parent = await deps.coreRepository.findWorkItemById(parentId);
      if (parent && parent.spaceId === existing.spaceId) {
        if (parent.id === workItemId || parent.id === existing.id) {
          throw new BadRequestException(
            'A work item cannot be set as its own parent',
          );
        }
        await validateHierarchyCycle(existing.id, parent, async (id) => {
          if (
            typeof deps.coreRepository.findWorkItemParentNode === 'function'
          ) {
            const stub = await deps.coreRepository
              .findWorkItemParentNode(id)
              .catch(() => null);
            if (stub) return stub;
          }
          return deps.coreRepository.findWorkItemById(id);
        });
        parentUpdate = { connect: { id: parent.id } };
        resolvedNewParentId = parent.id;
      } else {
        parentUpdate = { disconnect: true };
      }
    }
  }

  let milestoneUpdate:
    { connect: { id: string } } | { disconnect: true } | undefined;
  if (updateWorkItemDto.milestoneId !== undefined) {
    if (!updateWorkItemDto.milestoneId) {
      milestoneUpdate = { disconnect: true };
    } else {
      if (!isUuid(updateWorkItemDto.milestoneId)) {
        throw new BadRequestException('Invalid milestoneId UUID');
      }
      if (typeof deps.coreRepository.findMilestoneById === 'function') {
        const milestone = await deps.coreRepository.findMilestoneById(
          updateWorkItemDto.milestoneId,
          existing.spaceId,
        );
        if (!milestone) {
          throw new BadRequestException(
            'Invalid milestoneId: milestone does not belong to this project',
          );
        }
      }
      milestoneUpdate = { connect: { id: updateWorkItemDto.milestoneId } };
    }
  }

  const resolvedContent =
    updateWorkItemDto.content !== undefined
      ? updateWorkItemDto.content
      : updateWorkItemDto.description;

  const updated = await deps.coreRepository.updateWorkItem(existing.id, {
    ...(updateWorkItemDto.title !== undefined && {
      title: updateWorkItemDto.title,
    }),
    ...(resolvedContent !== undefined && {
      content: resolvedContent,
    }),
    ...(targetColumnId !== undefined && {
      state: { connect: { id: targetColumnId } },
      completed: targetIsCompleted,
    }),
    ...(updateWorkItemDto.priority !== undefined && {
      priority: mapPriority(updateWorkItemDto.priority),
    }),
    ...(updateWorkItemDto.rank !== undefined && {
      rank: updateWorkItemDto.rank,
    }),
    ...(resolvedUpdateLabels !== undefined && {
      labels: resolvedUpdateLabels,
    }),
    ...(updateWorkItemDto.relations !== undefined && {
      relations: toPrismaInputJson(updateWorkItemDto.relations) ?? [],
    }),
    ...(updateWorkItemDto.startDate !== undefined && {
      startDate: updateWorkItemDto.startDate
        ? new Date(updateWorkItemDto.startDate)
        : null,
    }),
    ...(updateWorkItemDto.dueDate !== undefined && {
      dueDate: updateWorkItemDto.dueDate
        ? new Date(updateWorkItemDto.dueDate)
        : null,
    }),
    ...(updateWorkItemDto.timeSpent !== undefined && {
      timeSpent: updateWorkItemDto.timeSpent,
    }),
    ...(assigneeUpdate !== undefined && { assignee: assigneeUpdate }),
    ...(parentUpdate !== undefined && { parentWorkItem: parentUpdate }),
    ...(milestoneUpdate !== undefined && { milestone: milestoneUpdate }),
    ...(validAssigneeIds !== undefined && { assigneeIds: validAssigneeIds }),
  });

  if (
    updateWorkItemDto.attachments !== undefined &&
    typeof deps.coreRepository.syncAttachments === 'function'
  ) {
    await deps.coreRepository.syncAttachments(
      existing.id,
      existing.spaceId,
      userId,
      updateWorkItemDto.attachments,
    );
  }

  await deps.invalidateCache(existing.spaceId, existing.id);
  if (existing.parentWorkItemId) {
    await deps.invalidateCache(existing.spaceId, existing.parentWorkItemId);
  }
  if (
    resolvedNewParentId &&
    resolvedNewParentId !== existing.parentWorkItemId
  ) {
    await deps.invalidateCache(existing.spaceId, resolvedNewParentId);
  }

  deps.eventHandler.dispatchUpdateEvents(
    existing,
    updateWorkItemDto,
    userId,
    targetColumnId,
  );
  const labelLookup = await deps.buildLabelLookup(
    updated.spaceId,
    updated.labels || [],
  );
  const formatted = formatWorkItem(updated, labelLookup);
  return { workItem: formatted };
}

export async function executeDuplicateWorkItem(
  deps: CoreServiceHelperDeps,
  workItemId: string,
  userId: string,
  destinationProjectId?: string,
) {
  const source = await deps.coreRepository.findWorkItemById(workItemId);
  if (!source) throw new NotFoundException('WorkItem not found');

  const sourceMemberRole = await deps.coreRepository.findProjectMemberRole(
    source.spaceId,
    userId,
  );
  if (!sourceMemberRole) {
    throw new ForbiddenException(
      'Insufficient permissions to access source work item',
    );
  }

  if (destinationProjectId && destinationProjectId !== source.spaceId) {
    const destMemberRole = await deps.coreRepository.findProjectMemberRole(
      destinationProjectId,
      userId,
    );
    if (
      !destMemberRole ||
      !['owner', 'coordinator', 'contributor'].includes(
        destMemberRole.toLowerCase(),
      )
    ) {
      throw new ForbiddenException(
        'Insufficient permissions to create work items in destination project',
      );
    }
  }

  let cloned!: Awaited<ReturnType<CoreRepository['createWorkItem']>>;
  let targetProjectId = destinationProjectId || source.spaceId;
  for (let attempt = 0; attempt < 3; attempt++) {
    const built = await deps.cloneHandler.buildCloneData(
      source,
      userId,
      destinationProjectId,
    );
    targetProjectId = built.targetProjectId;
    try {
      cloned = await deps.coreRepository.createWorkItem(built.cloneData);
      break;
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code !== 'P2002' || attempt === 2) throw err;
      await deps.idHandler.resetSequenceCache?.(targetProjectId);
    }
  }
  await deps.invalidateCache(targetProjectId, cloned.id);
  deps.eventHandler.emitWorkItemDuplicated({
    workItemId: cloned.id,
    actorId: userId,
    projectId: targetProjectId,
  });

  return {
    workItem: formatWorkItem(cloned),
    message: 'WorkItem duplicated successfully',
  };
}

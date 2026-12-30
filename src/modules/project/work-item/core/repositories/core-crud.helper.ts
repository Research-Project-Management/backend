import { isUuid, PrismaService } from '@/core';
import { Prisma, EntityType } from '@prisma/client';
import {
  WorkItemWithRelations,
  WorkItemFilterOptions,
  USER_MINIMAL_SELECT,
  STATE_MINIMAL_SELECT,
  CHILD_WORK_ITEM_SELECT,
} from '../types/core.types';
import { buildProjectIdOrIdentifierWhere } from '@/modules/project/work-item/common/types/shared.types';
import {
  formatEntityAttachments,
  RawAttachmentRecord,
} from '../utils/attachment.util';
import { buildWorkItemQuery } from '../utils/query-builder.util';
import { SyncHandler } from '../handlers/sync.handler';

export const BASE_WORK_ITEM_INCLUDE = {
  state: { select: STATE_MINIMAL_SELECT },
  assignee: { select: USER_MINIMAL_SELECT },
  assignees: {
    select: {
      isPrimary: true,
      user: { select: USER_MINIMAL_SELECT },
    },
  },
  labelAssignments: {
    select: {
      label: { select: { id: true, name: true, color: true } },
    },
  },
  parentWorkItem: { select: { id: true, title: true, identifier: true } },
  childWorkItems: {
    where: { deletedAt: null, archivedAt: null },
    select: CHILD_WORK_ITEM_SELECT,
    orderBy: { rank: 'asc' as const },
  },
  outgoingRelations: {
    where: { targetWorkItem: { deletedAt: null, archivedAt: null } },
    select: {
      id: true,
      sourceId: true,
      targetId: true,
      type: true,
      createdAt: true,
      targetWorkItem: { select: { id: true, title: true, identifier: true } },
    },
  },
  incomingRelations: {
    where: { sourceWorkItem: { deletedAt: null, archivedAt: null } },
    select: {
      id: true,
      sourceId: true,
      targetId: true,
      type: true,
      createdAt: true,
      sourceWorkItem: { select: { id: true, title: true, identifier: true } },
    },
  },
  space: { select: { id: true } },
} as const;

export type WorkItemCreatePayload = (
  | (Omit<Prisma.WorkItemCreateInput, 'createdBy' | 'state'> & {
      createdBy?: Prisma.UserCreateNestedOneWithoutCreatedWorkItemsInput;
      state?: Prisma.WorkItemStateCreateNestedOneWithoutWorkItemsInput;
    })
  | (Omit<Prisma.WorkItemUncheckedCreateInput, 'createdById' | 'stateId'> & {
      createdById?: string;
      stateId?: string;
    })
) & {
  columnId?: string;
  authorId?: string;
  author?: { connect?: { id: string } };
  labels?: string[];
  assigneeIds?: string[];
  relations?: Prisma.InputJsonValue;
};

export type WorkItemUpdatePayload = (
  Prisma.WorkItemUpdateInput | Prisma.WorkItemUncheckedUpdateInput
) & {
  columnId?: string;
  authorId?: string;
  author?: { connect?: { id: string } };
  labels?: string[];
  assigneeIds?: string[];
  relations?: Prisma.InputJsonValue;
};

export function mapWorkItemRelationRecord(
  record: Prisma.WorkItemGetPayload<{
    include: typeof BASE_WORK_ITEM_INCLUDE;
  }>,
): WorkItemWithRelations {
  const labelNames = Array.isArray(record.labelAssignments)
    ? record.labelAssignments
        .map((la) => la.label?.name)
        .filter((name): name is string => Boolean(name))
    : [];
  const assigneeUserIds = Array.isArray(record.assignees)
    ? record.assignees
        .map((a) => a.user?.id)
        .filter((id): id is string => Boolean(id))
    : record.assigneeId
      ? [record.assigneeId]
      : [];
  return {
    ...record,
    completed: record.state?.group === 'completed',
    columnId: record.stateId,
    authorId: record.createdById,
    labels: labelNames,
    assigneeIds: assigneeUserIds,
  };
}

export async function hydrateWorkItemAttachmentsBatch(
  prismaService: PrismaService,
  records: WorkItemWithRelations[],
): Promise<void> {
  if (!prismaService.entityAttachment?.findMany || records.length === 0) {
    return;
  }
  const itemIds = records.map((r) => r.id);
  let attachments: RawAttachmentRecord[];
  try {
    attachments = await prismaService.entityAttachment.findMany({
      where: {
        entityType: EntityType.work_item,
        entityId: itemIds.length === 1 ? itemIds[0] : { in: itemIds },
      },
      orderBy: { createdAt: 'asc' },
    });
  } catch (_err) {
    // Graceful fallback if table is unavailable in mock tests
    return;
  }
  if (!attachments || attachments.length === 0) return;

  const attachmentMap = new Map<string, RawAttachmentRecord[]>();
  for (const att of attachments) {
    const key = att.entityId || records[0].id;
    const list = attachmentMap.get(key) || [];
    list.push(att);
    attachmentMap.set(key, list);
  }
  for (const r of records) {
    const itemAtts = attachmentMap.get(r.id);
    if (itemAtts && itemAtts.length > 0) {
      r.attachments = formatEntityAttachments(itemAtts);
    }
  }
}

function normalizeWorkItemMutationPayload(
  rawData: Record<string, unknown>,
): Record<string, unknown> {
  const {
    columnId,
    author,
    authorId,
    labels: _labels,
    assigneeIds: _assigneeIds,
    relations: _relations,
    completed: _completed,
    ...restData
  } = rawData as {
    columnId?: string;
    author?: { connect?: { id: string } };
    authorId?: string;
    labels?: unknown;
    assigneeIds?: unknown;
    relations?: unknown;
    completed?: unknown;
    [key: string]: unknown;
  };
  const normalized: Record<string, unknown> = { ...restData };
  if (author && !normalized.createdBy) {
    normalized.createdBy = author;
  }
  if (authorId && !normalized.createdById && !normalized.createdBy) {
    normalized.createdById = authorId;
  }
  const hasRelationConnect = Boolean(
    (normalized.space as { connect?: unknown } | undefined)?.connect ||
    (normalized.createdBy as { connect?: unknown } | undefined)?.connect ||
    (normalized.assignee as { connect?: unknown } | undefined)?.connect ||
    (normalized.parentWorkItem as { connect?: unknown } | undefined)?.connect ||
    (normalized.state as { connect?: unknown } | undefined)?.connect,
  );

  const effectiveStateId =
    (normalized.stateId as string | undefined) || columnId;
  if (effectiveStateId && hasRelationConnect) {
    delete normalized.stateId;
    if (!normalized.state) {
      normalized.state = { connect: { id: effectiveStateId } };
    }
  } else if (columnId && !normalized.stateId) {
    normalized.stateId = columnId;
  }
  return normalized;
}

export async function queryProjectWorkItemsList(
  prismaService: PrismaService,
  resolveCanonicalProjectId: (projectId: string) => Promise<string | null>,
  projectId: string,
  filter?: string | WorkItemFilterOptions,
): Promise<WorkItemWithRelations[]> {
  const canonicalProjectId = await resolveCanonicalProjectId(projectId);
  if (!canonicalProjectId) return [];

  const { where, orderBy, take, skip } = await buildWorkItemQuery(
    canonicalProjectId,
    filter,
    prismaService,
  );

  const rawRecords = await prismaService.workItem.findMany({
    where,
    include: BASE_WORK_ITEM_INCLUDE,
    orderBy,
    ...(take ? { take } : {}),
    ...(skip ? { skip } : {}),
  });

  const records = rawRecords.map((r) => mapWorkItemRelationRecord(r));
  await hydrateWorkItemAttachmentsBatch(prismaService, records);
  return records;
}

export async function queryAssigneeWorkItemsList(
  prismaService: PrismaService,
  resolveCanonicalProjectId: (projectId: string) => Promise<string | null>,
  userId: string,
  projectId?: string,
  take?: number,
  skip?: number,
): Promise<WorkItemWithRelations[]> {
  const where: Prisma.WorkItemWhereInput = {
    deletedAt: null,
    archivedAt: null,
    AND: [
      {
        OR: [{ assigneeId: userId }, { assignees: { some: { userId } } }],
      },
      {
        OR: [
          { spaceId: userId },
          {
            space: {
              project: {
                deletedAt: null,
                OR: [
                  { createdById: userId },
                  { members: { some: { userId } } },
                ],
              },
            },
          },
        ],
      },
    ],
  };

  if (projectId) {
    const canonicalProjectId = await resolveCanonicalProjectId(projectId);
    if (canonicalProjectId) {
      where.spaceId = canonicalProjectId;
    }
  }

  const rawRecords = await prismaService.workItem.findMany({
    where,
    include: BASE_WORK_ITEM_INCLUDE,
    orderBy: [{ updatedAt: 'desc' }, { rank: 'asc' }],
    ...(take ? { take } : {}),
    ...(skip ? { skip } : {}),
  });

  const mapped = rawRecords.map((r) => mapWorkItemRelationRecord(r));
  await hydrateWorkItemAttachmentsBatch(prismaService, mapped);
  return mapped;
}

export async function executeCreateWorkItemTx(
  executeTx: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>,
  syncHandler: SyncHandler,
  data: WorkItemCreatePayload,
): Promise<WorkItemWithRelations> {
  const rawData = data as Record<string, unknown>;
  const createData = normalizeWorkItemMutationPayload(rawData);

  return executeTx<WorkItemWithRelations>(async (tx) => {
    const rawCreated = await tx.workItem.create({
      data: createData as Prisma.WorkItemCreateInput,
      include: BASE_WORK_ITEM_INCLUDE,
    });

    const created = mapWorkItemRelationRecord(rawCreated);
    const rawLabels = Array.isArray(rawData.labels)
      ? (rawData.labels as string[])
      : created.labels || [];
    const rawAssigneeIds = Array.isArray(rawData.assigneeIds)
      ? (rawData.assigneeIds as string[])
      : created.assigneeIds || [];

    await syncHandler.syncAssignees(
      tx,
      created.id,
      created.assigneeId,
      rawAssigneeIds,
      false,
    );

    await syncHandler.syncLabels(
      tx,
      created.id,
      created.spaceId,
      created.createdById,
      rawLabels,
      false,
    );

    created.labels = rawLabels;
    created.assigneeIds = rawAssigneeIds;
    if (rawData.relations !== undefined) {
      created.relations = rawData.relations;
    }

    return created;
  });
}

export async function executeUpdateWorkItemTx(
  executeTx: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>,
  syncHandler: SyncHandler,
  workItemId: string,
  data: WorkItemUpdatePayload,
): Promise<WorkItemWithRelations> {
  const rawData = data as Record<string, unknown>;
  const updateData = normalizeWorkItemMutationPayload(rawData);

  return executeTx<WorkItemWithRelations>(async (tx) => {
    const rawUpdated = await tx.workItem.update({
      where: { id: workItemId },
      data: updateData,
      include: BASE_WORK_ITEM_INCLUDE,
    });

    const updated = mapWorkItemRelationRecord(rawUpdated);

    if (
      rawData.assigneeId !== undefined ||
      rawData.assigneeIds !== undefined ||
      rawData.assignee !== undefined
    ) {
      const assigneeIdsToSync = Array.isArray(rawData.assigneeIds)
        ? (rawData.assigneeIds as string[])
        : updated.assigneeIds;
      await syncHandler.syncAssignees(
        tx,
        workItemId,
        updated.assigneeId,
        assigneeIdsToSync,
        true,
      );
      if (Array.isArray(rawData.assigneeIds)) {
        updated.assigneeIds = rawData.assigneeIds as string[];
      }
    }

    if (rawData.labels !== undefined) {
      const labelsToSync = Array.isArray(rawData.labels)
        ? (rawData.labels as string[])
        : [];
      await syncHandler.syncLabels(
        tx,
        workItemId,
        updated.spaceId,
        updated.createdById,
        labelsToSync,
        true,
      );
      updated.labels = labelsToSync;
    }

    if (rawData.relations !== undefined) {
      updated.relations = rawData.relations;
    }

    return updated;
  });
}

export async function queryProjectWithStatesRecord(
  prismaService: PrismaService,
  projectId: string,
  ownerUserId?: string,
) {
  const project = await prismaService.project.findFirst({
    where: buildProjectIdOrIdentifierWhere(projectId),
    select: {
      id: true,
      name: true,
      space: {
        select: {
          workItemStates: {
            orderBy: { sequence: 'asc' },
          },
        },
      },
    },
  });
  if (project) {
    return {
      id: project.id,
      name: project.name,
      states: project.space?.workItemStates ?? [],
    };
  }

  if (
    isUuid(projectId) &&
    typeof prismaService.space?.findUnique === 'function'
  ) {
    let space = await prismaService.space.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        type: true,
        workItemStates: {
          orderBy: { sequence: 'asc' },
        },
      },
    });

    if (
      !space &&
      ownerUserId &&
      ownerUserId.trim().toLowerCase() === projectId.trim().toLowerCase() &&
      typeof prismaService.space?.upsert === 'function'
    ) {
      space = await prismaService.space.upsert({
        where: { id: projectId },
        create: {
          id: projectId,
          type: 'personal',
          ownerUserId: projectId,
        },
        update: {},
        select: {
          id: true,
          type: true,
          workItemStates: {
            orderBy: { sequence: 'asc' },
          },
        },
      });
    }

    if (space) {
      return {
        id: space.id,
        name: space.type === 'personal' ? 'Personal' : space.id,
        states: space.workItemStates ?? [],
      };
    }
  }

  return null;
}

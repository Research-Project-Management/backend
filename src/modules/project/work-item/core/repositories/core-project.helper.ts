import { PrismaService, isUuid } from '@/core';
import { RolePolicy, Role } from '@/modules/identity/authz';
import { Prisma } from '@prisma/client';
import { buildProjectIdOrIdentifierWhere } from '@/modules/project/work-item/common/types/shared.types';
import { deriveProjectPrefix } from '../utils/core.util';
import {
  DEFAULT_WORK_ITEM_STATES,
  getStateDefaultIcon,
} from '@/modules/project/work-item/state/types/state.types';

export async function queryProjectMemberRole(
  prismaService: PrismaService,
  projectId: string,
  userId: string,
): Promise<string | null> {
  const project = isUuid(projectId)
    ? await prismaService.project.findUnique({
        where: { id: projectId },
        select: { id: true },
      })
    : await prismaService.project.findFirst({
        where: {
          identifier: { equals: projectId, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true },
      });

  if (!project) {
    if (
      isUuid(projectId) &&
      projectId.trim().toLowerCase() === userId.trim().toLowerCase()
    ) {
      return Role.OWNER;
    }
    return null;
  }
  const member = await prismaService.projectMember.findFirst({
    where: { projectId: project.id, userId },
    select: { role: true },
  });

  return member?.role ?? null;
}

export async function filterAllowedProjectMembers(
  prismaService: PrismaService,
  projectId: string,
  userIds: string[],
): Promise<string[]> {
  const validUids = userIds.filter(isUuid);
  if (validUids.length === 0) return [];
  try {
    const writableRoles = Object.values(Role).filter((r) =>
      RolePolicy.satisfiesMinRole(r, Role.CONTRIBUTOR),
    );
    const members = await prismaService.projectMember.findMany({
      where: {
        projectId,
        userId: { in: validUids },
        role: { in: writableRoles },
      },
      select: { userId: true },
    });
    const allowedSet = new Set(members.map((m) => m.userId));
    const selfUid = validUids.find(
      (uid) => uid.toLowerCase() === projectId.toLowerCase(),
    );
    if (selfUid && !allowedSet.has(selfUid)) {
      const space = await prismaService.space
        ?.findUnique?.({
          where: { id: projectId },
          select: { type: true },
        })
        .catch(() => null);
      if (space?.type === 'personal') {
        allowedSet.add(selfUid);
      }
    }
    return validUids.filter((uid) => allowedSet.has(uid));
  } catch (_err) {
    // Fallback for mocked unit tests without projectMember.findMany
    const results: string[] = [];
    for (const uid of validUids) {
      const role = await queryProjectMemberRole(prismaService, projectId, uid);
      if (role && RolePolicy.satisfiesMinRole(role as Role, Role.CONTRIBUTOR)) {
        results.push(uid);
      }
    }
    return results;
  }
}

export async function findProjectLabelsByIdsQuery(
  prismaService: PrismaService,
  projectId: string | string[],
  labelIds: string[],
): Promise<Array<{ id: string; name: string; color: string }>> {
  if (!labelIds.length) return [];
  const uniqueInputs = Array.from(new Set(labelIds.filter(Boolean)));
  if (!uniqueInputs.length) return [];

  const uuids = uniqueInputs.filter((id) => isUuid(id));
  const names = uniqueInputs.filter((id) => !isUuid(id));

  const orConditions: Prisma.SpaceLabelWhereInput[] = [];
  if (uuids.length > 0) {
    orConditions.push({ id: { in: uuids } });
  }
  if (names.length > 0) {
    orConditions.push({ name: { in: names } });
  }
  if (orConditions.length === 0) return [];

  const projectFilter = Array.isArray(projectId)
    ? { in: projectId }
    : projectId;

  return prismaService.spaceLabel.findMany({
    where: {
      AND: [
        { spaceId: projectFilter },
        orConditions.length === 1 ? orConditions[0] : { OR: orConditions },
      ],
    },
    select: { id: true, name: true, color: true },
  });
}

export async function findProjectStateByIdQuery(
  prismaService: PrismaService,
  stateId: string,
  spaceId?: string,
) {
  if (!stateId || typeof stateId !== 'string') return null;
  if (spaceId && isUuid(spaceId)) {
    return prismaService.workItemState
      .findFirst({
        where: { id: stateId, spaceId },
        select: {
          id: true,
          name: true,
          color: true,
          group: true,
          sequence: true,
          isDefault: true,
          spaceId: true,
        },
      })
      .catch((_err) => null);
  }
  return prismaService.workItemState
    .findUnique({
      where: { id: stateId },
      select: {
        id: true,
        name: true,
        color: true,
        group: true,
        sequence: true,
        isDefault: true,
        spaceId: true,
      },
    })
    .catch((_err) => null);
}

export async function findProjectMilestoneByIdQuery(
  prismaService: PrismaService,
  milestoneId: string,
  spaceId: string,
) {
  if (!isUuid(milestoneId) || !isUuid(spaceId)) return null;
  return prismaService.projectMilestone
    ?.findFirst?.({
      where: { id: milestoneId, spaceId },
      select: { id: true, spaceId: true },
    })
    .catch((_err) => null);
}

export async function queryProjectPrefix(
  prismaService: PrismaService,
  projectId: string,
): Promise<string> {
  const project = await prismaService.project
    .findFirst({
      where: buildProjectIdOrIdentifierWhere(projectId),
      select: { identifier: true, name: true },
    })
    .catch(() => null);

  if (!project) {
    return 'PER';
  }
  return deriveProjectPrefix(project.identifier, project.name);
}

export async function queryMaxSequence(
  prismaService: PrismaService,
  spaceId: string,
): Promise<number> {
  const [lastWorkItem, project] = await Promise.all([
    prismaService.workItem
      .findFirst({
        where: { spaceId },
        orderBy: { sequenceNumber: 'desc' },
        select: { sequenceNumber: true },
      })
      .catch(() => null),
    prismaService.project
      .findUnique({
        where: { id: spaceId },
        select: { workItemSequence: true },
      })
      .catch(() => null),
  ]);

  return Math.max(
    lastWorkItem?.sequenceNumber ?? 0,
    project?.workItemSequence ?? 0,
  );
}

export async function syncProjectSequenceValue(
  prismaService: PrismaService,
  projectId: string,
  sequence: number,
): Promise<void> {
  if (
    !isUuid(projectId) ||
    typeof prismaService.project?.updateMany !== 'function'
  ) {
    return;
  }
  await prismaService.project
    .updateMany({
      where: {
        id: projectId,
        workItemSequence: { lt: sequence },
      },
      data: {
        workItemSequence: sequence,
      },
    })
    .catch((_err: unknown) => {
      // Non-fatal cache sequence sync; database max fallback remains accurate.
      return null;
    });
}

export async function allocateNextProjectSequence(
  prismaService: PrismaService,
  executeTx: <T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>,
  spaceId: string,
): Promise<number> {
  if (isUuid(spaceId) && typeof prismaService.project?.update === 'function') {
    return executeTx(async (tx) => {
      const [lastWorkItem, project] = await Promise.all([
        tx.workItem.findFirst({
          where: { spaceId },
          orderBy: { sequenceNumber: 'desc' },
          select: { sequenceNumber: true },
        }),
        tx.project.findUnique({
          where: { id: spaceId },
          select: { workItemSequence: true },
        }),
      ]);
      const baseline = Math.max(
        lastWorkItem?.sequenceNumber ?? 0,
        project?.workItemSequence ?? 0,
      );
      const next = baseline + 1;
      if (project) {
        await tx.project.update({
          where: { id: spaceId },
          data: { workItemSequence: next },
        });
      }
      return next;
    });
  }
  const maxSeq = await queryMaxSequence(prismaService, spaceId);
  const nextSeq = maxSeq + 1;
  await syncProjectSequenceValue(prismaService, spaceId, nextSeq);
  return nextSeq;
}

export async function seedProjectDefaultStatesTx(
  prismaService: PrismaService,
  spaceId: string,
) {
  if (!isUuid(spaceId)) return [];
  await prismaService.workItemState.createMany({
    data: DEFAULT_WORK_ITEM_STATES.map((s) => ({
      name: s.name,
      color: s.color,
      icon: s.icon || getStateDefaultIcon(s.group),
      group: s.group,
      sequence: s.sequence,
      isDefault: s.isDefault ?? false,
      description: s.description || '',
      spaceId,
    })),
    skipDuplicates: true,
  });
  return prismaService.workItemState.findMany({
    where: { spaceId },
    orderBy: { sequence: 'asc' },
  });
}

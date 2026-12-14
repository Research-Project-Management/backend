import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntityType } from '@prisma/client';
import { isUuid } from '@/core';
import { getAttachmentMeta } from '@/modules/project/work-item/core/utils/attachment.util';
import type { AttachmentHelperDeps } from './attachment.helper-types';

export async function linkWorkItemEntityHelper(
  deps: AttachmentHelperDeps,
  workItemId: string,
  entityType: EntityType,
  entityId: string,
  description?: string,
): Promise<void> {
  try {
    if (deps.attachmentRepository.upsertEntityLink) {
      await deps.attachmentRepository.upsertEntityLink(
        workItemId,
        entityType,
        entityId,
        description,
      );
    } else if (deps.prismaService?.workItemEntityLink) {
      await deps.prismaService.workItemEntityLink.upsert({
        where: {
          workItemId_entityType_entityId: {
            workItemId,
            entityType,
            entityId,
          },
        },
        create: { workItemId, entityType, entityId, description },
        update: { description },
      });
    }
  } catch (err) {
    deps.logger.warn(
      `Failed to link ${entityType} to work item ${workItemId}: ${(err as Error).message}`,
    );
  }
}

async function unlinkWorkItemEntityHelper(
  deps: AttachmentHelperDeps,
  workItemId: string,
  entityType: EntityType,
  entityId: string,
): Promise<void> {
  try {
    if (deps.attachmentRepository.deleteEntityLink) {
      await deps.attachmentRepository.deleteEntityLink(
        workItemId,
        entityType,
        entityId,
      );
    } else if (deps.prismaService?.workItemEntityLink) {
      await deps.prismaService.workItemEntityLink.deleteMany({
        where: { workItemId, entityType, entityId },
      });
    }
  } catch (err) {
    deps.logger.warn(
      `Failed to unlink ${entityType} from work item ${workItemId}: ${(err as Error).message}`,
    );
  }
}

export async function detachLinkedEntityHelper(
  deps: AttachmentHelperDeps,
  workItemId: string,
  targetId: string,
  entityType: 'page' | 'paper',
) {
  const workItem = await deps.requireWorkItem(workItemId);
  const metaKey = entityType === 'page' ? 'pageId' : 'paperId';
  const prismaEntityType =
    entityType === 'page' ? EntityType.page : EntityType.paper;
  const label = entityType === 'page' ? 'Page' : 'Paper';

  const records = await deps.attachmentRepository.findByEntity(
    EntityType.work_item,
    workItem.id,
  );
  const target = records.find(
    (r) => r.id === targetId || getAttachmentMeta(r)[metaKey] === targetId,
  );
  if (target) {
    await deps.attachmentRepository.delete(target.id);
  }

  const resolvedEntityId = getAttachmentMeta(target)[metaKey] || targetId;
  await unlinkWorkItemEntityHelper(
    deps,
    workItem.id,
    prismaEntityType,
    resolvedEntityId,
  );

  return deps.buildAttachmentMutationResponse(
    workItem.id,
    `${label} detached successfully`,
  );
}

export async function detachFileAttachmentHelper(
  deps: AttachmentHelperDeps,
  workItemId: string,
  fileId: string,
  authorId: string | undefined,
  deleteAttachmentFn: (id: string, authorId?: string) => Promise<unknown>,
) {
  const workItem = await deps.requireWorkItem(workItemId);
  const records = await deps.attachmentRepository.findByEntity(
    EntityType.work_item,
    workItem.id,
  );
  const target = records.find(
    (r) =>
      r.id === fileId ||
      getAttachmentMeta(r).fileId === fileId ||
      Boolean(r.url?.includes(fileId)),
  );

  if (target) {
    if (getAttachmentMeta(target).source === 'work-item') {
      await deleteAttachmentFn(target.id, authorId);
    } else {
      await assertAttachmentAccessHelper(deps, target, authorId, true);
      await deps.attachmentRepository.delete(target.id);
      await deps.invalidateCache(workItem.projectId, workItem.id);
      deps.emitAttachmentEvent('attachment.deleted', {
        attachmentId: target.id,
        entityType: EntityType.work_item,
        entityId: workItem.id,
        authorId,
        projectId: workItem.projectId,
      });
    }
  }

  return deps.buildAttachmentMutationResponse(
    workItem.id,
    'File detached successfully',
  );
}

export async function detachLinkAttachmentHelper(
  deps: AttachmentHelperDeps,
  workItemId: string,
  linkIndexOrId: string | number,
) {
  const workItem = await deps.requireWorkItem(workItemId);
  const records = await deps.attachmentRepository.findByEntity(
    EntityType.work_item,
    workItem.id,
  );
  const linkRecords = records.filter(
    (r) =>
      getAttachmentMeta(r).category === 'link' ||
      r.mimeType === 'text/uri-list',
  );

  const idx = Number(linkIndexOrId);
  const target =
    linkRecords.find((r) => r.id === String(linkIndexOrId)) ||
    (!Number.isNaN(idx) ? linkRecords[idx] : undefined);

  if (target) {
    await deps.attachmentRepository.delete(target.id);
  }

  return deps.buildAttachmentMutationResponse(
    workItem.id,
    'Link detached successfully',
  );
}

export async function assertAttachmentAccessHelper(
  deps: AttachmentHelperDeps,
  attachment: {
    projectId?: string | null;
    spaceId?: string | null;
    authorId?: string | null;
    createdById?: string | null;
    uploadedBy?: string | null;
  },
  userId: string | undefined,
  requireWrite = false,
): Promise<void> {
  if (!userId || !deps.prismaService) return;
  const effectiveSpaceId = attachment.projectId ?? attachment.spaceId;
  if (effectiveSpaceId && effectiveSpaceId === userId) {
    return;
  }
  if (effectiveSpaceId) {
    if (deps.accessService) {
      const context = await deps.accessService.getMemberAccessContext(
        effectiveSpaceId,
        userId,
      );
      if (!context) {
        throw new ForbiddenException(
          'You do not have access to this attachment',
        );
      }
      if (requireWrite && context.role === 'reviewer') {
        throw new ForbiddenException(
          'Reviewers cannot delete project attachments',
        );
      }
      return;
    }

    const [member, ownedProject] = await Promise.all([
      deps.prismaService.projectMember.findUnique({
        where: {
          projectId_userId: { projectId: effectiveSpaceId, userId },
        },
        select: { role: true },
      }),
      deps.prismaService.project?.findFirst
        ? deps.prismaService.project.findFirst({
            where: { id: effectiveSpaceId, deletedAt: null },
            select: { createdById: true },
          })
        : Promise.resolve(null),
    ]);
    const isCreator = ownedProject?.createdById === userId;
    if (!member && !isCreator) {
      throw new ForbiddenException('You do not have access to this attachment');
    }
    if (requireWrite && !isCreator && member?.role === 'reviewer') {
      throw new ForbiddenException(
        'Reviewers cannot delete project attachments',
      );
    }
    return;
  }
  const ownerId =
    attachment.createdById ?? attachment.authorId ?? attachment.uploadedBy;
  if (ownerId && ownerId !== userId) {
    throw new ForbiddenException('You do not have access to this attachment');
  }
}

export async function deleteAttachmentRecordHelper(
  deps: AttachmentHelperDeps,
  id: string,
  authorId?: string,
) {
  const attachment = await deps.attachmentRepository.findById(id);
  if (!attachment) {
    throw new NotFoundException(`Attachment ${id} not found`);
  }
  await assertAttachmentAccessHelper(deps, attachment, authorId, true);

  const metaFileId = getAttachmentMeta(attachment).fileId;
  const urlMatch = attachment.url?.match(
    /\/api\/v1\/(?:files|experiments\/files)\/([a-zA-Z0-9_-]+)/,
  );
  const fileId = metaFileId || urlMatch?.[1];

  const targetSpaceId = attachment.projectId ?? authorId;
  if (fileId && deps.filesPort?.deleteFile) {
    try {
      if (targetSpaceId) {
        await deps.filesPort.deleteFile(fileId, { spaceId: targetSpaceId });
      } else {
        await deps.filesPort.deleteFile(fileId);
      }
    } catch (err: unknown) {
      deps.logger.warn(
        `Failed to delete storage file ${fileId}: ${(err as Error).message}`,
      );
    }
  } else if (attachment.storageKey && deps.filesPort?.deleteObject) {
    try {
      await deps.filesPort.deleteObject(attachment.storageKey);
    } catch (err: unknown) {
      deps.logger.warn(
        `Failed to delete storage object ${attachment.storageKey}: ${(err as Error).message}`,
      );
    }
  }

  await deps.attachmentRepository.delete(id);

  if (attachment.entityType === EntityType.work_item) {
    await deps.invalidateCache(attachment.projectId, attachment.entityId);
  }

  deps.emitAttachmentEvent('attachment.deleted', {
    attachmentId: id,
    entityType: attachment.entityType,
    entityId: attachment.entityId,
    authorId,
    ...(attachment.projectId ? { projectId: attachment.projectId } : {}),
  });

  return { success: true, id };
}

export async function queryWorkItemsByLinkedEntityHelper(
  deps: AttachmentHelperDeps,
  entityType: EntityType,
  entityId: string,
  userId?: string,
) {
  if (
    !entityId?.trim() ||
    (entityType !== EntityType.paper && !isUuid(entityId))
  ) {
    return [];
  }

  const links = deps.attachmentRepository.findLinkedWorkItems
    ? await deps.attachmentRepository.findLinkedWorkItems(entityType, entityId)
    : deps.prismaService?.workItemEntityLink
      ? await deps.prismaService.workItemEntityLink.findMany({
          where: {
            entityType,
            entityId,
            workItem: { deletedAt: null, archivedAt: null },
          },
          include: {
            workItem: {
              select: {
                id: true,
                identifier: true,
                title: true,
                stateId: true,
                state: true,
                priority: true,
                projectId: true,
                createdAt: true,
                updatedAt: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        })
      : [];

  let authorizedLinks = links;
  if (userId && deps.prismaService && links.length > 0) {
    const projectIds = Array.from(
      new Set(
        links
          .map((l) => l.workItem?.projectId)
          .filter((pid): pid is string => Boolean(pid)),
      ),
    );
    if (projectIds.length > 0) {
      const [memberships, ownedProjects] = await Promise.all([
        deps.prismaService.projectMember.findMany({
          where: { userId, projectId: { in: projectIds } },
          select: { projectId: true },
        }),
        deps.prismaService.project?.findMany
          ? deps.prismaService.project.findMany({
              where: {
                id: { in: projectIds },
                createdById: userId,
                deletedAt: null,
              },
              select: { id: true },
            })
          : Promise.resolve([]),
      ]);
      const allowed = new Set([
        ...memberships.map((m) => m.projectId),
        ...ownedProjects.map((p) => p.id),
      ]);
      authorizedLinks = links.filter((l) =>
        Boolean(l.workItem?.projectId && allowed.has(l.workItem.projectId)),
      );
    } else {
      authorizedLinks = [];
    }
  }

  return authorizedLinks.map((link) => ({
    linkId: link.id,
    entityType: link.entityType,
    entityId: link.entityId,
    description: link.description,
    createdAt: link.createdAt,
    workItem: {
      ...link.workItem,
      columnId: link.workItem.stateId,
    },
  }));
}

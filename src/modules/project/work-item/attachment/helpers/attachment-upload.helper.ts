import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityType } from '@prisma/client';
import type { FastifyRequest } from 'fastify';
import { isUuid } from '@/core';
import { getFileContentPath } from '@/modules/files/types/files.type';
import {
  PresignAttachmentDto,
  PresignedAttachmentResponse,
} from '../dto/attachment.dto';
import type { AttachmentHelperDeps } from './attachment.helper-types';

export async function assertUploadedBlobOwnershipHelper(
  deps: AttachmentHelperDeps,
  spaceId: string | null | undefined,
  userId: string,
  storageKey?: string,
  url?: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  const metaFileId =
    metadata && typeof metadata.fileId === 'string'
      ? metadata.fileId
      : undefined;
  const urlMatch = url?.match(
    /\/api\/v1\/(?:files|experiments\/files)\/([a-zA-Z0-9_-]+)/,
  );
  const fileId = metaFileId || urlMatch?.[1];

  if (
    fileId &&
    isUuid(fileId) &&
    typeof deps.filesPort?.verifyBlobOwnership === 'function'
  ) {
    const owned = await deps.filesPort.verifyBlobOwnership({
      fileId,
      userId,
      spaceId: spaceId ?? userId,
    });
    if (!owned) {
      throw new ForbiddenException(
        'You do not have permission to attach this file',
      );
    }
  }

  if (
    storageKey &&
    !storageKey.startsWith('http://') &&
    !storageKey.startsWith('https://') &&
    deps.prismaService?.fileBlob?.findFirst
  ) {
    const blob = await deps.prismaService.fileBlob.findFirst({
      where: { storageKey },
      select: { id: true },
    });
    if (blob && typeof deps.filesPort?.verifyBlobOwnership === 'function') {
      const owned = await deps.filesPort.verifyBlobOwnership({
        fileId: blob.id,
        userId,
        spaceId: spaceId ?? userId,
      });
      if (!owned) {
        throw new ForbiddenException(
          'You do not have permission to attach this storage object',
        );
      }
    }
  }
}

export async function generatePresignedAttachmentUpload(
  deps: AttachmentHelperDeps,
  dto: PresignAttachmentDto,
  userId: string,
): Promise<PresignedAttachmentResponse> {
  if (dto.size && dto.size > 100 * 1024 * 1024) {
    throw new BadRequestException('Attachment size exceeds 100MB limit');
  }

  const cleanName = dto.filename.replace(/[^a-zA-Z0-9.-]/g, '_');
  const contentType =
    dto.contentType || dto.mimeType || 'application/octet-stream';

  if (deps.filesPort?.presignUpload) {
    const resolvedSpaceId =
      dto.spaceId ??
      (dto.entityType === EntityType.work_item && dto.entityId
        ? (await deps.findWorkItem(dto.entityId))?.spaceId
        : undefined);
    if (!resolvedSpaceId) {
      throw new BadRequestException(
        'spaceId is required for attachment upload',
      );
    }
    await deps.assertProjectWriteAccess(resolvedSpaceId, userId);
    const presigned = await deps.filesPort.presignUpload({
      userId,
      spaceId: resolvedSpaceId,
      filename: cleanName,
      mimeType: contentType,
      sizeBytes: dto.size || 0,
    });
    const resolvedFileId = presigned.fileUuid || presigned.blob?.id || '';
    const fileUrl = presigned.url || getFileContentPath(resolvedFileId);
    return {
      signedUrl: presigned.uploadUrl || '',
      uploadUrl: presigned.uploadUrl || '',
      storageKey: presigned.storageKey,
      fileUrl,
      publicUrl: fileUrl,
      entityType: dto.entityType || EntityType.work_item,
      entityId: dto.entityId || '',
    };
  }

  throw new BadRequestException(
    'Object storage direct upload is not configured',
  );
}

export async function uploadMultipartAttachmentHelper(
  deps: AttachmentHelperDeps,
  req: FastifyRequest,
  authorId: string,
) {
  if (!req.isMultipart?.()) {
    throw new BadRequestException('Content-Type must be multipart/form-data');
  }

  let buffer: Buffer | null = null;
  let filename = 'attachment';
  let mimeType = 'application/octet-stream';
  const fields: Record<string, string> = {};

  for await (const part of req.parts()) {
    if (part.type === 'file') {
      filename = part.filename;
      mimeType = part.mimetype;
      buffer = await part.toBuffer();
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }

  if (!buffer) {
    throw new BadRequestException('No file payload found in multipart request');
  }

  const params = req.params as Record<string, string | undefined> | undefined;
  const routeWorkItemId = params?.workItemId || params?.id;
  const entityId = routeWorkItemId || fields.entityId;
  if (!entityId) {
    throw new BadRequestException(
      'entityId is required in multipart form data or URL parameter',
    );
  }

  const entityType = (fields.entityType || 'work_item') as EntityType;
  let resolvedEntityId = entityId;
  let resolvedSpaceId = fields.spaceId;

  if (entityType === EntityType.work_item) {
    const workItem = await deps.findWorkItem(entityId);
    if (workItem) {
      resolvedEntityId = workItem.id;
      resolvedSpaceId = workItem.spaceId ?? resolvedSpaceId;
    } else if (routeWorkItemId) {
      throw new NotFoundException(`Work item ${routeWorkItemId} not found`);
    }
  }

  if (resolvedSpaceId) {
    await deps.assertProjectWriteAccess(resolvedSpaceId, authorId);
  } else {
    throw new BadRequestException(
      'A canonical spaceId is required for multipart attachment upload',
    );
  }

  if (!deps.filesPort) {
    throw new BadRequestException('Storage provider is not available');
  }

  const uploadRes = await deps.filesPort.uploadFile({
    userId: authorId,
    filename,
    buffer,
    mimeType,
    spaceId: resolvedSpaceId,
  });
  const url = uploadRes.url;
  const finalKey = uploadRes.path;
  const fileId = uploadRes.fileId;

  let attachment;
  try {
    attachment = await deps.attachmentRepository.create(
      {
        entityType,
        entityId: resolvedEntityId,
        filename,
        url,
        storageKey: finalKey,
        size: buffer.length,
        mimeType,
        spaceId: resolvedSpaceId,
        metadata: {
          ...(fileId ? { fileId } : {}),
          source: 'work-item',
          category: 'file',
          name: filename,
        },
      },
      authorId,
    );
  } catch (error: unknown) {
    if (fileId && deps.filesPort?.deleteFile) {
      try {
        await deps.filesPort.deleteFile(
          fileId,
          resolvedSpaceId ? { spaceId: resolvedSpaceId } : undefined,
        );
      } catch (cleanupError: unknown) {
        deps.logger.warn(
          `Failed to release uploaded attachment blob ${fileId} after metadata persistence failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
        );
      }
    }
    throw error;
  }

  if (entityType === EntityType.work_item) {
    await deps.invalidateCache(resolvedSpaceId, resolvedEntityId);
  }

  deps.emitAttachmentEvent('attachment.created', {
    attachmentId: attachment.id,
    entityType,
    entityId: resolvedEntityId,
    authorId,
    ...(resolvedSpaceId ? { spaceId: resolvedSpaceId } : {}),
  });

  return {
    ...attachment,
    id: attachment.id,
    file: {
      id: attachment.id,
      name: filename,
      filename,
      url,
      size: buffer.length,
      type: mimeType,
      mimeType,
      fileId,
      createdAt: attachment.createdAt,
    },
  };
}

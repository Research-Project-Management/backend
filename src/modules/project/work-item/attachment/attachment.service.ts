import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
  Inject,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { FastifyRequest } from 'fastify';
import { AttachmentRepository } from './attachment.repository';
import { FILES_PORT } from '@/modules/files/files.constant';
import {
  IFilesPort,
  getFileContentPath,
} from '@/modules/files/types/files.type';

import { PrismaService, RedisCacheService, isUuid } from '@/core';
import {
  AddAttachmentDto,
  AttachPageDto,
  AttachPaperDto,
  AttachFileDto,
  AttachLinkDto,
  PresignAttachmentDto,
  PresignedAttachmentResponse,
} from './dto/attachment.dto';
import { EntityType } from '@prisma/client';
import { formatWorkItem } from '@/modules/project/work-item/core/utils/core.util';
import {
  formatEntityAttachments,
  getAttachmentMeta,
} from '@/modules/project/work-item/core/utils/attachment.util';
import { USER_MINIMAL_SELECT } from '@/modules/project/work-item/common/types/shared.types';
import { invalidateWorkItemCache } from '@/modules/project/work-item/common/constants/redis.constant';
import { AccessService } from '@/modules/project/project/access';

@Injectable()
export class AttachmentService {
  private readonly logger = new Logger(AttachmentService.name);

  constructor(
    private readonly attachmentRepository: AttachmentRepository,
    private readonly prismaService: PrismaService,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly accessService?: AccessService,
  ) {}

  private async assertProjectWriteAccess(
    projectId: string | null | undefined,
    userId: string,
  ): Promise<void> {
    if (!projectId || !userId || !this.accessService) return;
    const context = await this.accessService.getMemberAccessContext(
      projectId,
      userId,
    );
    if (!context) {
      throw new ForbiddenException('You do not have access to this project');
    }
    if (context.role === 'reviewer') {
      throw new ForbiddenException(
        'Reviewers cannot modify project attachments',
      );
    }
  }

  private async assertUploadedBlobOwnership(
    projectId: string | null | undefined,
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
      typeof this.filesPort?.verifyBlobOwnership === 'function'
    ) {
      const owned = await this.filesPort.verifyBlobOwnership({
        fileId,
        userId,
        spaceId: projectId ?? userId,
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
      this.prismaService?.fileBlob?.findFirst
    ) {
      const blob = await this.prismaService.fileBlob.findFirst({
        where: { storageKey },
        select: { id: true },
      });
      if (blob && typeof this.filesPort?.verifyBlobOwnership === 'function') {
        const owned = await this.filesPort.verifyBlobOwnership({
          fileId: blob.id,
          userId,
          spaceId: projectId ?? userId,
        });
        if (!owned) {
          throw new ForbiddenException(
            'You do not have permission to attach this storage object',
          );
        }
      }
    }
  }

  private async invalidateCache(
    projectId?: string | null,
    workItemId?: string,
  ) {
    await invalidateWorkItemCache(this.cache, { projectId, workItemId });
  }

  private async findWorkItem(workItemId: string) {
    if (this.attachmentRepository.findWorkItem) {
      const found = await this.attachmentRepository.findWorkItem(workItemId);
      if (found) return found;
    }
    if (!this.prismaService?.workItem) return null;
    if (isUuid(workItemId) || !this.prismaService.workItem.findFirst) {
      return this.prismaService.workItem.findUnique({
        where: { id: workItemId },
        select: { id: true, projectId: true },
      });
    }
    return this.prismaService.workItem.findFirst({
      where: {
        identifier: { equals: workItemId, mode: 'insensitive' },
        deletedAt: null,
      },
      select: { id: true, projectId: true },
    });
  }

  private async requireWorkItem(workItemId: string) {
    const workItem = await this.findWorkItem(workItemId);
    if (!workItem) {
      throw new NotFoundException(`Work item ${workItemId} not found`);
    }
    return workItem;
  }

  private emitAttachmentEvent(
    event: 'attachment.created' | 'attachment.deleted',
    payload: {
      attachmentId: string;
      entityType: EntityType;
      entityId: string;
      authorId?: string;
      projectId?: string | null;
    },
  ) {
    this.eventEmitter?.emit(event, payload);
  }

  /**
   * Generates a presigned upload URL for direct cloud upload (R2/S3).
   */
  async generatePresignedUpload(
    dto: PresignAttachmentDto,
    userId: string,
  ): Promise<PresignedAttachmentResponse> {
    if (dto.size && dto.size > 100 * 1024 * 1024) {
      throw new BadRequestException('Attachment size exceeds 100MB limit');
    }

    const cleanName = dto.filename.replace(/[^a-zA-Z0-9.-]/g, '_');
    const contentType =
      dto.contentType || dto.mimeType || 'application/octet-stream';

    if (this.filesPort?.presignUpload) {
      const presigned = await this.filesPort.presignUpload({
        userId,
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

  /**
   * Direct multipart file upload streaming into storage and recording metadata.
   */
  async uploadMultipart(req: FastifyRequest, authorId: string) {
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
      throw new BadRequestException(
        'No file payload found in multipart request',
      );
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
    let resolvedProjectId = fields.projectId;

    if (entityType === EntityType.work_item) {
      const workItem = await this.findWorkItem(entityId);
      if (workItem) {
        resolvedEntityId = workItem.id;
        resolvedProjectId = workItem.projectId;
      } else if (routeWorkItemId) {
        throw new NotFoundException(`Work item ${routeWorkItemId} not found`);
      }
    }

    if (resolvedProjectId) {
      await this.assertProjectWriteAccess(resolvedProjectId, authorId);
    }

    if (!this.filesPort) {
      throw new BadRequestException('Storage provider is not available');
    }

    const uploadRes = await this.filesPort.uploadFile({
      userId: authorId,
      filename,
      buffer,
      mimeType,
      spaceId: resolvedProjectId ?? authorId,
    });
    const url = uploadRes.url;
    const finalKey = uploadRes.path;
    const fileId = uploadRes.fileId;

    const attachment = await this.attachmentRepository.create(
      {
        entityType,
        entityId: resolvedEntityId,
        filename,
        url,
        storageKey: finalKey,
        size: buffer.length,
        mimeType,
        projectId: resolvedProjectId,
        metadata: {
          ...(fileId ? { fileId } : {}),
          source: 'work-item',
          category: 'file',
          name: filename,
        },
      },
      authorId,
    );

    if (entityType === EntityType.work_item) {
      await this.invalidateCache(resolvedProjectId, resolvedEntityId);
    }

    this.emitAttachmentEvent('attachment.created', {
      attachmentId: attachment.id,
      entityType,
      entityId: resolvedEntityId,
      authorId,
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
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

  private async getFormattedWorkItem(workItemId: string) {
    const basic = await this.requireWorkItem(workItemId);
    const workItem = this.attachmentRepository.findWorkItemWithDetails
      ? await this.attachmentRepository.findWorkItemWithDetails(basic.id)
      : await this.prismaService?.workItem?.findUnique({
          where: { id: basic.id },
          include: {
            assignee: { select: USER_MINIMAL_SELECT },
            parentWorkItem: {
              select: { id: true, title: true, identifier: true },
            },
            childWorkItems: {
              select: {
                id: true,
                title: true,
                identifier: true,
                stateId: true,
                completed: true,
                rank: true,
                assigneeId: true,
                assignee: { select: USER_MINIMAL_SELECT },
                dueDate: true,
              },
            },
            project: { select: { id: true } },
          },
        });

    if (!workItem) {
      throw new NotFoundException(`Work item ${workItemId} not found`);
    }

    const records = await this.attachmentRepository.findByEntity(
      EntityType.work_item,
      basic.id,
    );
    await this.invalidateCache(basic.projectId, basic.id);
    return formatWorkItem({
      ...workItem,
      attachments: formatEntityAttachments(records),
    });
  }

  private async buildAttachmentMutationResponse<
    K extends string,
    V extends Record<string, unknown>,
  >(workItemId: string, message: string, extraKey?: K, extraValue?: V) {
    const formattedWorkItem = await this.getFormattedWorkItem(workItemId);
    return {
      message,
      workItem: formattedWorkItem,
      item: formattedWorkItem,
      ...(extraKey && extraValue ? { [extraKey]: extraValue } : {}),
    };
  }

  /**
   * Retrieves all attachments for a work item.
   */
  async getAttachments(workItemId: string) {
    const workItem = await this.requireWorkItem(workItemId);
    const records = await this.attachmentRepository.findByEntity(
      EntityType.work_item,
      workItem.id,
    );
    const center = formatEntityAttachments(records);

    return {
      workItemId: workItem.id,
      total: records.length,
      attachments: records,
      center,
      pages: center.pages,
      papers: center.papers,
      files: center.files,
      links: center.links,
    };
  }

  /**
   * Adds an attachment to a work item.
   */
  async addAttachment(
    workItemId: string,
    dto: AddAttachmentDto,
    authorId: string,
  ) {
    const workItem = await this.requireWorkItem(workItemId);
    await this.assertUploadedBlobOwnership(
      workItem.projectId,
      authorId,
      dto.storageKey,
      dto.url,
      dto.metadata,
    );
    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: dto.filename || dto.name || 'attachment',
        url: dto.url,
        storageKey: dto.storageKey,
        size: dto.size || 0,
        mimeType: dto.mimeType || 'application/octet-stream',
        projectId: workItem.projectId,
        metadata: dto.metadata,
      },
      authorId,
    );

    await this.invalidateCache(workItem.projectId, workItem.id);

    this.emitAttachmentEvent('attachment.created', {
      attachmentId: attachment.id,
      entityType: EntityType.work_item,
      entityId: workItem.id,
      authorId,
      projectId: workItem.projectId,
    });

    return attachment;
  }

  /**
   * Removes an attachment from a work item.
   */
  async removeAttachment(
    workItemId: string,
    attachmentId: string,
    authorId: string,
  ) {
    const workItem = await this.requireWorkItem(workItemId);
    const attachment = await this.attachmentRepository.findById(attachmentId);
    if (!attachment) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }
    if (
      attachment.entityType !== EntityType.work_item ||
      attachment.entityId !== workItem.id
    ) {
      throw new ForbiddenException(
        'Attachment does not belong to the specified work item',
      );
    }
    const res = await this.deleteAttachment(attachmentId, authorId);
    await this.invalidateCache(workItem.projectId, workItem.id);
    return res;
  }

  private async linkEntity(
    workItemId: string,
    entityType: EntityType,
    entityId: string,
    description?: string,
  ): Promise<void> {
    try {
      if (this.attachmentRepository.upsertEntityLink) {
        await this.attachmentRepository.upsertEntityLink(
          workItemId,
          entityType,
          entityId,
          description,
        );
      } else if (this.prismaService?.workItemEntityLink) {
        await this.prismaService.workItemEntityLink.upsert({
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
      this.logger.warn(
        `Failed to link ${entityType} to work item ${workItemId}: ${(err as Error).message}`,
      );
    }
  }

  private async unlinkEntity(
    workItemId: string,
    entityType: EntityType,
    entityId: string,
  ): Promise<void> {
    try {
      if (this.attachmentRepository.deleteEntityLink) {
        await this.attachmentRepository.deleteEntityLink(
          workItemId,
          entityType,
          entityId,
        );
      } else if (this.prismaService?.workItemEntityLink) {
        await this.prismaService.workItemEntityLink.deleteMany({
          where: { workItemId, entityType, entityId },
        });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to unlink ${entityType} from work item ${workItemId}: ${(err as Error).message}`,
      );
    }
  }

  private async detachLinkedEntity(
    workItemId: string,
    targetId: string,
    entityType: 'page' | 'paper',
  ) {
    const workItem = await this.requireWorkItem(workItemId);
    const metaKey = entityType === 'page' ? 'pageId' : 'paperId';
    const prismaEntityType =
      entityType === 'page' ? EntityType.page : EntityType.paper;
    const label = entityType === 'page' ? 'Page' : 'Paper';

    const records = await this.attachmentRepository.findByEntity(
      EntityType.work_item,
      workItem.id,
    );
    const target = records.find(
      (r) => r.id === targetId || getAttachmentMeta(r)[metaKey] === targetId,
    );
    if (target) {
      await this.attachmentRepository.delete(target.id);
    }

    const resolvedEntityId = getAttachmentMeta(target)[metaKey] || targetId;
    await this.unlinkEntity(workItem.id, prismaEntityType, resolvedEntityId);

    return this.buildAttachmentMutationResponse(
      workItem.id,
      `${label} detached successfully`,
    );
  }

  async attachPage(workItemId: string, dto: AttachPageDto, authorId: string) {
    const workItem = await this.requireWorkItem(workItemId);
    const title = dto.title?.trim() || 'Untitled Page';
    const pageId = dto.pageId;

    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: title,
        url: `/pages/${pageId}`,
        mimeType: 'application/x-page',
        size: 0,
        projectId: workItem.projectId,
        metadata: { category: 'page', pageId, title },
      },
      authorId,
    );

    await this.linkEntity(workItem.id, EntityType.page, pageId, title);

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'Page attached successfully',
      'page',
      {
        id: attachment.id,
        pageId,
        title,
        addedAt: attachment.createdAt.toISOString(),
      },
    );
  }

  async detachPage(workItemId: string, pageId: string, _authorId?: string) {
    return this.detachLinkedEntity(workItemId, pageId, 'page');
  }

  async attachPaper(workItemId: string, dto: AttachPaperDto, authorId: string) {
    const workItem = await this.requireWorkItem(workItemId);
    const title = dto.title?.trim() || 'Untitled Paper';
    const paperId = dto.paperId;
    const url = dto.doi ? `https://doi.org/${dto.doi}` : '';

    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: title,
        url,
        mimeType: 'application/x-paper',
        size: 0,
        projectId: workItem.projectId,
        metadata: {
          category: 'paper',
          paperId,
          title,
          doi: dto.doi || null,
          citationKey: dto.citationKey || null,
        },
      },
      authorId,
    );

    await this.linkEntity(workItem.id, EntityType.paper, paperId, title);

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'Paper attached successfully',
      'paper',
      {
        id: attachment.id,
        paperId,
        title,
        doi: dto.doi,
        citationKey: dto.citationKey,
        addedAt: attachment.createdAt.toISOString(),
      },
    );
  }

  async detachPaper(workItemId: string, paperId: string, _authorId?: string) {
    return this.detachLinkedEntity(workItemId, paperId, 'paper');
  }

  async attachFile(workItemId: string, dto: AttachFileDto, authorId: string) {
    const workItem = await this.requireWorkItem(workItemId);
    await this.assertUploadedBlobOwnership(
      workItem.projectId,
      authorId,
      undefined,
      dto.url,
    );
    const parsedSize =
      typeof dto.size === 'string'
        ? parseInt(dto.size, 10) || 0
        : dto.size || 0;

    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: dto.name,
        url: dto.url,
        mimeType: dto.type || 'application/octet-stream',
        size: parsedSize,
        projectId: workItem.projectId,
        metadata: { category: 'file', name: dto.name },
      },
      authorId,
    );

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'File attached successfully',
      'file',
      {
        id: attachment.id,
        name: dto.name,
        url: dto.url,
        size: parsedSize,
        type: dto.type,
        uploadedAt: attachment.createdAt.toISOString(),
      },
    );
  }

  async detachFile(workItemId: string, fileId: string, authorId?: string) {
    const workItem = await this.requireWorkItem(workItemId);
    const records = await this.attachmentRepository.findByEntity(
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
        await this.deleteAttachment(target.id, authorId);
      } else {
        await this.assertAttachmentAccess(target, authorId, true);
        await this.attachmentRepository.delete(target.id);
        await this.invalidateCache(workItem.projectId, workItem.id);
        this.emitAttachmentEvent('attachment.deleted', {
          attachmentId: target.id,
          entityType: EntityType.work_item,
          entityId: workItem.id,
          authorId,
          projectId: workItem.projectId,
        });
      }
    }

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'File detached successfully',
    );
  }

  async attachLink(workItemId: string, dto: AttachLinkDto, authorId: string) {
    const workItem = await this.requireWorkItem(workItemId);
    const title = dto.title?.trim() || dto.url;

    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: title,
        url: dto.url,
        mimeType: 'text/uri-list',
        size: 0,
        projectId: workItem.projectId,
        metadata: { category: 'link', title, url: dto.url },
      },
      authorId,
    );

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'Link attached successfully',
      'link',
      {
        title,
        url: dto.url,
        addedAt: attachment.createdAt.toISOString(),
      },
    );
  }

  async detachLink(
    workItemId: string,
    linkIndexOrId: string | number,
    _authorId?: string,
  ) {
    const workItem = await this.requireWorkItem(workItemId);
    const records = await this.attachmentRepository.findByEntity(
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
      await this.attachmentRepository.delete(target.id);
    }

    return this.buildAttachmentMutationResponse(
      workItem.id,
      'Link detached successfully',
    );
  }

  private async assertAttachmentAccess(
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
    if (!userId || !this.prismaService) return;
    const effectiveSpaceId = attachment.projectId ?? attachment.spaceId;
    if (effectiveSpaceId && effectiveSpaceId === userId) {
      return;
    }
    if (effectiveSpaceId) {
      if (this.accessService) {
        const context = await this.accessService.getMemberAccessContext(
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
        this.prismaService.projectMember.findUnique({
          where: {
            projectId_userId: { projectId: effectiveSpaceId, userId },
          },
          select: { role: true },
        }),
        this.prismaService.project?.findFirst
          ? this.prismaService.project.findFirst({
              where: { id: effectiveSpaceId, deletedAt: null },
              select: { createdById: true },
            })
          : Promise.resolve(null),
      ]);
      const isCreator = ownedProject?.createdById === userId;
      if (!member && !isCreator) {
        throw new ForbiddenException(
          'You do not have access to this attachment',
        );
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

  /**
   * Retrieves a single attachment by ID.
   */
  async getAttachmentById(id: string, userId?: string) {
    const attachment = await this.attachmentRepository.findById(id);
    if (!attachment) {
      throw new NotFoundException(`Attachment ${id} not found`);
    }
    await this.assertAttachmentAccess(attachment, userId, false);
    return attachment;
  }

  /**
   * Deletes an attachment from database and underlying storage.
   */
  async deleteAttachment(id: string, authorId?: string) {
    const attachment = await this.attachmentRepository.findById(id);
    if (!attachment) {
      throw new NotFoundException(`Attachment ${id} not found`);
    }
    await this.assertAttachmentAccess(attachment, authorId, true);

    const metaFileId = getAttachmentMeta(attachment).fileId;
    const urlMatch = attachment.url?.match(
      /\/api\/v1\/(?:files|experiments\/files)\/([a-zA-Z0-9_-]+)/,
    );
    const fileId = metaFileId || urlMatch?.[1];

    const targetSpaceId = attachment.projectId ?? authorId;
    if (fileId && this.filesPort?.deleteFile) {
      try {
        if (targetSpaceId) {
          await this.filesPort.deleteFile(fileId, { spaceId: targetSpaceId });
        } else {
          await this.filesPort.deleteFile(fileId);
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Failed to delete storage file ${fileId}: ${(err as Error).message}`,
        );
      }
    } else if (attachment.storageKey && this.filesPort?.deleteObject) {
      try {
        await this.filesPort.deleteObject(attachment.storageKey);
      } catch (err: unknown) {
        this.logger.warn(
          `Failed to delete storage object ${attachment.storageKey}: ${(err as Error).message}`,
        );
      }
    }

    await this.attachmentRepository.delete(id);

    if (attachment.entityType === EntityType.work_item) {
      await this.invalidateCache(attachment.projectId, attachment.entityId);
    }

    this.emitAttachmentEvent('attachment.deleted', {
      attachmentId: id,
      entityType: attachment.entityType,
      entityId: attachment.entityId,
      authorId,
      ...(attachment.projectId ? { projectId: attachment.projectId } : {}),
    });

    return { success: true, id };
  }

  /**
   * Retrieves all work items linked to a specific entity (e.g. page or paper).
   */
  async getWorkItemsByLinkedEntity(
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

    const links = this.attachmentRepository.findLinkedWorkItems
      ? await this.attachmentRepository.findLinkedWorkItems(
          entityType,
          entityId,
        )
      : this.prismaService?.workItemEntityLink
        ? await this.prismaService.workItemEntityLink.findMany({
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
    if (userId && this.prismaService && links.length > 0) {
      const projectIds = Array.from(
        new Set(
          links
            .map((l) => l.workItem?.projectId)
            .filter((pid): pid is string => Boolean(pid)),
        ),
      );
      if (projectIds.length > 0) {
        const [memberships, ownedProjects] = await Promise.all([
          this.prismaService.projectMember.findMany({
            where: { userId, projectId: { in: projectIds } },
            select: { projectId: true },
          }),
          this.prismaService.project?.findMany
            ? this.prismaService.project.findMany({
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
}

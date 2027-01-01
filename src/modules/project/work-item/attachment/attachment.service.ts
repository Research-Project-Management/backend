import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  Optional,
  Inject,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { FastifyRequest } from 'fastify';
import { AttachmentRepository } from './attachment.repository';
import { FILES_PORT } from '@/modules/files/files.constant';
import { IFilesPort } from '@/modules/files/types/files.type';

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
import { formatEntityAttachments } from '@/modules/project/work-item/core/utils/attachment.util';
import { USER_MINIMAL_SELECT } from '@/modules/project/work-item/common/types/shared.types';
import { invalidateWorkItemCache } from '@/modules/project/work-item/common/constants/redis.constant';
import { AuthzService, RolePolicy, Role } from '@/modules/identity/authz';
import type { AttachmentHelperDeps } from './helpers/attachment.helper-types';
import {
  assertUploadedBlobOwnershipHelper,
  generatePresignedAttachmentUpload,
  uploadMultipartAttachmentHelper,
} from './helpers/attachment-upload.helper';
import {
  assertAttachmentAccessHelper,
  deleteAttachmentRecordHelper,
  detachFileAttachmentHelper,
  detachLinkAttachmentHelper,
  detachLinkedEntityHelper,
  linkWorkItemEntityHelper,
  queryWorkItemsByLinkedEntityHelper,
} from './helpers/attachment-link.helper';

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
    @Optional() private readonly accessService?: AuthzService,
  ) {}

  private buildDeps(): AttachmentHelperDeps {
    return {
      attachmentRepository: this.attachmentRepository,
      prismaService: this.prismaService,
      filesPort: this.filesPort,
      eventEmitter: this.eventEmitter,
      cache: this.cache,
      accessService: this.accessService,
      logger: this.logger,
      assertProjectWriteAccess: (spaceId, userId) =>
        this.assertProjectWriteAccess(spaceId, userId),
      invalidateCache: (spaceId, workItemId) =>
        this.invalidateCache(spaceId, workItemId),
      findWorkItem: (workItemId) => this.findWorkItem(workItemId),
      requireWorkItem: (workItemId) => this.requireWorkItem(workItemId),
      emitAttachmentEvent: (event, payload) =>
        this.emitAttachmentEvent(event, payload),
      buildAttachmentMutationResponse: (
        workItemId,
        message,
        extraKey,
        extraValue,
      ) =>
        this.buildAttachmentMutationResponse(
          workItemId,
          message,
          extraKey,
          extraValue,
        ),
    };
  }

  private async assertProjectWriteAccess(
    spaceId: string | null | undefined,
    userId: string,
  ): Promise<void> {
    if (!spaceId || !userId || !this.accessService) return;
    const space = await this.prismaService.space.findUnique({
      where: { id: spaceId },
      select: { type: true, ownerUserId: true, projectId: true },
    });
    if (space?.type === 'personal') {
      if (space.ownerUserId === userId) return;
      throw new ForbiddenException('You do not have access to this space');
    }
    const projectId = space?.projectId;
    if (!projectId) {
      throw new ForbiddenException('Project space is not linked to a project');
    }
    const context = await this.accessService.getMemberAccessContext(
      projectId,
      userId,
    );
    if (!context) {
      throw new ForbiddenException('You do not have access to this project');
    }
    if (!RolePolicy.satisfiesMinRole(context.role as Role, Role.CONTRIBUTOR)) {
      throw new ForbiddenException(
        'Reviewers cannot modify project attachments',
      );
    }
  }

  private async invalidateCache(spaceId?: string | null, workItemId?: string) {
    await invalidateWorkItemCache(this.cache, {
      projectId: spaceId,
      workItemId,
    });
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
        select: { id: true, spaceId: true },
      });
    }
    return this.prismaService.workItem.findFirst({
      where: {
        identifier: { equals: workItemId, mode: 'insensitive' },
        deletedAt: null,
      },
      select: { id: true, spaceId: true },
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
      spaceId?: string | null;
    },
  ) {
    this.eventEmitter?.emit(event, payload);
  }

  async generatePresignedUpload(
    dto: PresignAttachmentDto,
    userId: string,
  ): Promise<PresignedAttachmentResponse> {
    return generatePresignedAttachmentUpload(this.buildDeps(), dto, userId);
  }

  async uploadMultipart(req: FastifyRequest, authorId: string) {
    return uploadMultipartAttachmentHelper(this.buildDeps(), req, authorId);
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
                rank: true,
                assigneeId: true,
                assignee: { select: USER_MINIMAL_SELECT },
                state: { select: { group: true } },
                dueDate: true,
              },
            },
            space: { select: { id: true } },
          },
        });

    if (!workItem) {
      throw new NotFoundException(`Work item ${workItemId} not found`);
    }

    const records = await this.attachmentRepository.findByEntity(
      EntityType.work_item,
      basic.id,
    );
    await this.invalidateCache(basic.spaceId, basic.id);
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
      ...(extraKey && extraValue ? { [extraKey]: extraValue } : {}),
    };
  }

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

  async addAttachment(
    workItemId: string,
    dto: AddAttachmentDto,
    authorId: string,
  ) {
    const workItem = await this.requireWorkItem(workItemId);
    await assertUploadedBlobOwnershipHelper(
      this.buildDeps(),
      workItem.spaceId,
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
        spaceId: workItem.spaceId ?? undefined,
        metadata: dto.metadata,
      },
      authorId,
    );

    await this.invalidateCache(workItem.spaceId, workItem.id);
    this.emitAttachmentEvent('attachment.created', {
      attachmentId: attachment.id,
      entityType: EntityType.work_item,
      entityId: workItem.id,
      authorId,
      spaceId: workItem.spaceId,
    });

    return attachment;
  }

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
    await this.invalidateCache(workItem.spaceId, workItem.id);
    return res;
  }

  async attachPage(workItemId: string, dto: AttachPageDto, authorId: string) {
    const deps = this.buildDeps();
    const workItem = await this.requireWorkItem(workItemId);
    const title = dto.title?.trim() || 'Untitled Page';
    const pageId = dto.pageId;

    const attachment = await this.attachmentRepository.create(
      {
        entityType: EntityType.work_item,
        entityId: workItem.id,
        filename: title,
        url: `/writing/${pageId}`,
        mimeType: 'application/x-page',
        size: 0,
        spaceId: workItem.spaceId ?? undefined,
        metadata: { category: 'page', pageId, title },
      },
      authorId,
    );
    await linkWorkItemEntityHelper(
      deps,
      workItem.id,
      EntityType.page,
      pageId,
      title,
    );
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
    return detachLinkedEntityHelper(
      this.buildDeps(),
      workItemId,
      pageId,
      'page',
    );
  }

  async attachPaper(workItemId: string, dto: AttachPaperDto, authorId: string) {
    const deps = this.buildDeps();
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
        spaceId: workItem.spaceId ?? undefined,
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
    await linkWorkItemEntityHelper(
      deps,
      workItem.id,
      EntityType.paper,
      paperId,
      title,
    );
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
    return detachLinkedEntityHelper(
      this.buildDeps(),
      workItemId,
      paperId,
      'paper',
    );
  }

  async attachFile(workItemId: string, dto: AttachFileDto, authorId: string) {
    const deps = this.buildDeps();
    const workItem = await this.requireWorkItem(workItemId);
    await assertUploadedBlobOwnershipHelper(
      deps,
      workItem.spaceId,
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
        spaceId: workItem.spaceId ?? undefined,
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
    return detachFileAttachmentHelper(
      this.buildDeps(),
      workItemId,
      fileId,
      authorId,
      (id, actorId) => this.deleteAttachment(id, actorId),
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
        spaceId: workItem.spaceId ?? undefined,
        metadata: { category: 'link', title, url: dto.url },
      },
      authorId,
    );
    return this.buildAttachmentMutationResponse(
      workItem.id,
      'Link attached successfully',
      'link',
      { title, url: dto.url, addedAt: attachment.createdAt.toISOString() },
    );
  }

  async detachLink(
    workItemId: string,
    linkIndexOrId: string | number,
    _authorId?: string,
  ) {
    return detachLinkAttachmentHelper(
      this.buildDeps(),
      workItemId,
      linkIndexOrId,
    );
  }

  async getAttachmentById(id: string, userId?: string) {
    const attachment = await this.attachmentRepository.findById(id);
    if (!attachment) {
      throw new NotFoundException(`Attachment ${id} not found`);
    }
    await assertAttachmentAccessHelper(
      this.buildDeps(),
      attachment,
      userId,
      false,
    );
    return attachment;
  }

  async deleteAttachment(id: string, authorId?: string) {
    return deleteAttachmentRecordHelper(this.buildDeps(), id, authorId);
  }

  async getWorkItemsByLinkedEntity(
    entityType: EntityType,
    entityId: string,
    userId?: string,
  ) {
    return queryWorkItemsByLinkedEntityHelper(
      this.buildDeps(),
      entityType,
      entityId,
      userId,
    );
  }
}

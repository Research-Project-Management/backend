import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { AttachmentService } from './attachment.service';
import {
  AddAttachmentDto,
  AttachPageDto,
  AttachPaperDto,
  AttachFileDto,
  AttachLinkDto,
  PresignAttachmentDto,
} from './dto/attachment.dto';
import {
  AttachmentMutationResponseDto,
  DeleteAttachmentResponseDto,
  EntityAttachmentRecordDto,
  LinkedEntityWorkItemItemDto,
  PresignedAttachmentResponseDto,
  UploadedAttachmentResponseDto,
  WorkItemAttachmentsListResponseDto,
} from './dto/attachment-response.dto';
import { EntityType } from '@prisma/client';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

@ApiTags('Work Item Attachments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class AttachmentController {
  constructor(private readonly attachmentService: AttachmentService) {}

  @Get('work-items/:workItemId/attachments')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get all attachments for a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(WorkItemAttachmentsListResponseDto, {
    description: 'Work item attachments list and grouped center payload',
  })
  async getAttachments(@Param('workItemId') workItemId: string) {
    return this.attachmentService.getAttachments(workItemId);
  }

  @Post('work-items/:workItemId/attachments')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add an attachment to a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(UploadedAttachmentResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Attachment added to work item',
  })
  async addAttachment(
    @Param('workItemId') workItemId: string,
    @Body() dto: AddAttachmentDto,
    @Req() req: FastifyRequest,
    @CurrentUser('id') userId: string,
  ) {
    if (
      (req as FastifyRequest & { isMultipart?: () => boolean }).isMultipart?.()
    ) {
      return this.attachmentService.uploadMultipart(req, userId);
    }
    return this.attachmentService.addAttachment(workItemId, dto, userId);
  }

  @Delete('work-items/:workItemId/attachments/:attachmentId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Delete an attachment from a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiParam({ name: 'attachmentId', description: 'Attachment ID' })
  @ApiEnvelopeResponse(DeleteAttachmentResponseDto, {
    description: 'Attachment removed from work item',
  })
  async removeAttachment(
    @Param('workItemId') workItemId: string,
    @Param('attachmentId') attachmentId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.removeAttachment(
      workItemId,
      attachmentId,
      userId,
    );
  }

  @Post('work-items/:workItemId/attach/pages')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Attach a page to a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Page attached to work item',
  })
  async attachPage(
    @Param('workItemId') workItemId: string,
    @Body() dto: AttachPageDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.attachPage(workItemId, dto, userId);
  }

  @Delete('work-items/:workItemId/attach/pages/:pageId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Detach a page from a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiParam({ name: 'pageId', description: 'Page ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    description: 'Page detached from work item',
  })
  async detachPage(
    @Param('workItemId') workItemId: string,
    @Param('pageId') pageId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.detachPage(workItemId, pageId, userId);
  }

  @Post('work-items/:workItemId/attach/papers')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Attach a research paper to a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Paper attached to work item',
  })
  async attachPaper(
    @Param('workItemId') workItemId: string,
    @Body() dto: AttachPaperDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.attachPaper(workItemId, dto, userId);
  }

  @Delete('work-items/:workItemId/attach/papers/:paperId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Detach a research paper from a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiParam({ name: 'paperId', description: 'Paper ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    description: 'Paper detached from work item',
  })
  async detachPaper(
    @Param('workItemId') workItemId: string,
    @Param('paperId') paperId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.detachPaper(workItemId, paperId, userId);
  }

  @Post('work-items/:workItemId/attach/files')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Attach a file to a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'File attached to work item',
  })
  async attachFile(
    @Param('workItemId') workItemId: string,
    @Body() dto: AttachFileDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.attachFile(workItemId, dto, userId);
  }

  @Delete('work-items/:workItemId/attach/files/:fileId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Detach a file from a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiParam({ name: 'fileId', description: 'File ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    description: 'File detached from work item',
  })
  async detachFile(
    @Param('workItemId') workItemId: string,
    @Param('fileId') fileId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.detachFile(workItemId, fileId, userId);
  }

  @Post('work-items/:workItemId/attach/links')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Attach an external link to a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Link attached to work item',
  })
  async attachLink(
    @Param('workItemId') workItemId: string,
    @Body() dto: AttachLinkDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.attachLink(workItemId, dto, userId);
  }

  @Delete('work-items/:workItemId/attach/links/:linkIndex')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Detach an external link from a work item' })
  @ApiParam({ name: 'workItemId', description: 'Work item ID' })
  @ApiParam({ name: 'linkIndex', description: 'Link index or ID' })
  @ApiEnvelopeResponse(AttachmentMutationResponseDto, {
    description: 'Link detached from work item',
  })
  async detachLink(
    @Param('workItemId') workItemId: string,
    @Param('linkIndex') linkIndex: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.detachLink(workItemId, linkIndex, userId);
  }

  @Post('work-items/:workItemId/attachments/presign')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Generate presigned URL for direct attachment upload',
  })
  @ApiEnvelopeResponse(PresignedAttachmentResponseDto, {
    description: 'Presigned attachment upload URLs and storage metadata',
  })
  async presign(
    @Param('workItemId') workItemId: string,
    @Body() dto: PresignAttachmentDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.generatePresignedUpload(
      {
        filename: dto.filename,
        contentType: dto.contentType,
        mimeType: dto.mimeType,
        size: dto.size,
        spaceId: dto.spaceId,
        entityType: dto.entityType || EntityType.work_item,
        entityId: workItemId,
      },
      userId,
    );
  }

  @Post('work-items/:workItemId/attachments/upload')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Multipart stream upload attachment directly' })
  @ApiEnvelopeResponse(UploadedAttachmentResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Multipart uploaded attachment record and file metadata',
  })
  async upload(@Req() req: FastifyRequest, @CurrentUser('id') userId: string) {
    return this.attachmentService.uploadMultipart(req, userId);
  }

  @Get('attachments/:id')
  @ApiOperation({ summary: 'Get single attachment metadata by ID' })
  @ApiParam({ name: 'id', description: 'Attachment UUID' })
  @ApiEnvelopeResponse(EntityAttachmentRecordDto, {
    description: 'Attachment metadata',
  })
  async getOne(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.attachmentService.getAttachmentById(id, userId);
  }

  @Delete('attachments/:id')
  @ApiOperation({ summary: 'Delete attachment by ID' })
  @ApiParam({ name: 'id', description: 'Attachment UUID' })
  @ApiEnvelopeResponse(DeleteAttachmentResponseDto, {
    description: 'Attachment deleted',
  })
  async deleteOne(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.attachmentService.deleteAttachment(id, userId);
  }

  @Get('entities/:entityType/:entityId/work-items')
  @ApiOperation({
    summary: 'Get all work items linked to an entity (page, paper, etc.)',
  })
  @ApiParam({
    name: 'entityType',
    description: 'Entity type (page, paper, work_item, etc.)',
  })
  @ApiParam({ name: 'entityId', description: 'Entity ID' })
  @ApiEnvelopeResponse(LinkedEntityWorkItemItemDto, {
    isArray: true,
    description: 'Work items linked to the entity',
  })
  async getWorkItemsByLinkedEntity(
    @Param('entityType') entityType: EntityType,
    @Param('entityId') entityId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachmentService.getWorkItemsByLinkedEntity(
      entityType,
      entityId,
      userId,
    );
  }
}

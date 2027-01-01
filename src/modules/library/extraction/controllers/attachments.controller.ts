import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  NotFoundException,
  HttpStatus,
  HttpCode,
  Res,
  Optional,
  ParseUUIDPipe,
} from '@nestjs/common';
import { type FastifyReply } from 'fastify';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  AttachmentListResponseDto,
  SingleAttachmentResponseDto,
  AttachmentResponseDto,
  ReExtractAttachmentResponseDto,
  AttachmentSuccessResponseDto,
  RenameAttachmentResponseDto,
  BatchRenameAttachmentsResponseDto,
  CaptureWebSnapshotResponseDto,
} from '@/modules/library/extraction/dto/attachments-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  CreateAttachmentDto,
  RenameAttachmentDto,
  BatchRenameAttachmentsDto,
  CaptureSnapshotDto,
} from '@/modules/library/extraction/dto/attachments.dto';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';
import { WebSnapshotService } from '@/modules/library/extraction/services/web-snapshot.service';

// Services

/**
 * Unified Space-Scoped Library Attachments Controller (`/api/v1/spaces/:spaceId/library`).
 * Enforces JwtAuthGuard and AuthzGuard.
 */
@ApiTags('Library Attachments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class AttachmentController {
  constructor(
    private readonly attachmentsService: AttachmentsService,
    @Optional()
    private readonly webSnapshotService?: WebSnapshotService,
  ) {}

  @Get('attachments/:attachmentId/thumbnail')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get thumbnail image for an attachment' })
  async getAttachmentThumbnail(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Res() res: FastifyReply,
    @Param('spaceId')
    paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const spaceId = paramSpaceId || querySpaceId;
    const thumbnail = await this.attachmentsService.getThumbnail(
      userId,
      attachmentId,
      spaceId,
    );

    res.header('Content-Type', thumbnail?.mimeType || 'image/webp');
    res.header('Cache-Control', 'private, max-age=86400');
    res.header('Vary', 'Authorization');
    return res.send(thumbnail?.buffer || Buffer.from(''));
  }

  @Get('items/:itemId/attachments')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get all attachments for a library item' })
  @ApiEnvelopeResponse(AttachmentListResponseDto)
  async getItemAttachments(
    @CurrentUser('id') userId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Param('spaceId')
    paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    return this.attachmentsService.getItemAttachments(
      userId,
      itemId,
      paramSpaceId || querySpaceId,
    );
  }

  @Get('attachments/:attachmentId')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get attachment details by ID' })
  @ApiEnvelopeResponse(SingleAttachmentResponseDto)
  async getItemAttachment(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Query('itemId', new ParseUUIDPipe({ optional: true })) itemId?: string,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    return this.attachmentsService.getItemAttachment(
      userId,
      itemId,
      attachmentId,
      paramSpaceId || querySpaceId,
    );
  }

  @Post('items/:itemId/attachments')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create and associate a new attachment' })
  @ApiEnvelopeResponse(AttachmentResponseDto, { status: HttpStatus.CREATED })
  async createAttachment(
    @CurrentUser('id') userId: string,
    @Param('itemId', new ParseUUIDPipe({ optional: true }))
    paramItemId: string | undefined,
    @Body() dto: CreateAttachmentDto,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    const itemId = paramItemId || dto.itemId;
    if (!itemId) {
      throw new NotFoundException(
        'Target itemId is required for attachment creation',
      );
    }

    return this.attachmentsService.createAttachment(
      {
        filename: dto.filename,
        url: dto.url,
        title: dto.title,
        mimeType: dto.mimeType,
        size: dto.size,
        fileHash: dto.fileHash,
        fileId: dto.fileId,
        linkMode: dto.linkMode,
        attachmentType: dto.attachmentType,
        isPrimary: dto.isPrimary,
        userId,
        itemId,
      },
      paramSpaceId || querySpaceId,
    );
  }

  @Post('attachments/:attachmentId/re-extract')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Trigger re-extraction on an attachment' })
  @ApiEnvelopeResponse(ReExtractAttachmentResponseDto, {
    status: HttpStatus.ACCEPTED,
  })
  async reExtractAttachment(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Param('spaceId')
    paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    return this.attachmentsService.reExtractAttachment(
      userId,
      attachmentId,
      paramSpaceId || querySpaceId,
    );
  }

  @Delete('attachments/:attachmentId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete an attachment' })
  @ApiEnvelopeResponse(AttachmentSuccessResponseDto)
  async deleteAttachment(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Param('spaceId')
    paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    return this.attachmentsService.deleteAttachment(
      userId,
      attachmentId,
      paramSpaceId || querySpaceId,
    );
  }

  @Post('items/:itemId/attachments/:attachmentId/set-primary')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set attachment as primary PDF for item' })
  @ApiEnvelopeResponse(AttachmentSuccessResponseDto)
  async setPrimaryAttachment(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Param('itemId', new ParseUUIDPipe({ optional: true }))
    paramItemId?: string,
    @Query('itemId') queryItemId?: string,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    const effectiveSpaceId = paramSpaceId || querySpaceId;
    const resolvedItemId =
      paramItemId ||
      queryItemId ||
      (await this.resolveAttachmentItemId(
        attachmentId,
        userId,
        effectiveSpaceId,
      ));

    return this.attachmentsService.setPrimaryAttachment(
      userId,
      resolvedItemId,
      attachmentId,
      effectiveSpaceId,
    );
  }

  @Patch('attachments/:attachmentId/rename')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Rename attachment file' })
  @ApiEnvelopeResponse(RenameAttachmentResponseDto)
  async renameAttachment(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Body() dto: RenameAttachmentDto,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    return this.attachmentsService.renameAttachment(
      userId,
      attachmentId,
      dto,
      paramSpaceId || querySpaceId,
    );
  }

  @Post('attachments/batch-rename')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Batch rename attachments' })
  @ApiEnvelopeResponse(BatchRenameAttachmentsResponseDto, {
    status: HttpStatus.CREATED,
  })
  async batchRenameAttachments(
    @CurrentUser('id') userId: string,
    @Body() dto: BatchRenameAttachmentsDto,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    return this.attachmentsService.batchRenameAttachments(
      userId,
      dto,
      paramSpaceId || querySpaceId,
    );
  }

  @Post('items/:itemId/attachments/snapshot')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({
    summary: 'Capture and archive a web snapshot for an item URL',
  })
  @ApiEnvelopeResponse(CaptureWebSnapshotResponseDto, {
    status: HttpStatus.CREATED,
  })
  async captureWebSnapshot(
    @CurrentUser('id') userId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() body: CaptureSnapshotDto,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId')
    paramSpaceId?: string,
  ) {
    if (!this.webSnapshotService) {
      throw new NotFoundException(
        'Web snapshot capability is disabled or unconfigured',
      );
    }
    const spaceId = paramSpaceId || querySpaceId;
    const targetUrl =
      body?.url?.trim() ||
      (await this.attachmentsService.resolveItemUrl(itemId, userId, spaceId));
    return this.webSnapshotService.captureAndAttach(targetUrl, itemId, userId, {
      title: body?.title,
      spaceId,
    });
  }

  private async resolveAttachmentItemId(
    attachmentId: string,
    userId?: string,
    spaceId?: string,
  ): Promise<string> {
    const attachment = await this.attachmentsService.assertAttachmentExists(
      attachmentId,
      userId,
      undefined,
      spaceId,
    );
    return attachment?.itemId || '';
  }
}

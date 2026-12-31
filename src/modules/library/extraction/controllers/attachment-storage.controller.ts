import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  NotImplementedException,
  PayloadTooLargeException,
  Inject,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FastifyRequest, FastifyReply } from 'fastify';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  StorageUploadResponseDto,
  PresignUploadResponseDto,
  CompletePresignResponseDto,
  InitiateMultipartResponseDto,
  MultipartPartUrlResponseDto,
  BatchMultipartPartUrlsResponseDto,
  CompleteMultipartResponseDto,
  AttachmentSuccessResponseDto,
  PresignedDownloadUrlResponseDto,
} from '@/modules/library/extraction/dto/extraction-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { FilesBatchPartUrlsDto } from '@/modules/files/files.dto';
import { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';
import {
  PresignUploadDto,
  CompletePresignDto,
  InitiateMultipartDto,
  CompleteMultipartDto,
  SAFE_ATTACHMENT_URL_REGEX,
} from '@/modules/library/extraction/dto/attachments.dto';
import {
  getProp,
  getStringField,
  isAsyncIterable,
  isRecord,
} from '@/modules/library/core';

export const MAX_LIBRARY_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * Unified Space-Scoped Library Storage Controller (`/api/v1/spaces/:spaceId/library`).
 * Enforces JwtAuthGuard and AuthzGuard.
 */
@ApiTags('Library Attachments - Storage Gateway')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class AttachmentStorageController {
  constructor(
    @Inject(FILES_PORT)
    private readonly filesPort: IFilesPort,
    private readonly attachmentsService: AttachmentsService,
  ) {}

  /** The AuthzGuard is the only authority for attachment scope. */
  private requireResolvedSpace(spaceId: string | null): string {
    if (!spaceId) {
      throw new ForbiddenException('Canonical space context is required');
    }
    return spaceId;
  }

  private isTrustedRedirectUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!SAFE_ATTACHMENT_URL_REGEX.test(trimmed)) {
      return false;
    }
    if (trimmed.startsWith('/api/')) {
      return true;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return false;
      }
      const allowedEndpoints = [
        process.env.S3_PUBLIC_URL,
        process.env.R2_PUBLIC_URL,
        process.env.S3_ENDPOINT,
        process.env.STORAGE_PUBLIC_URL,
      ].filter(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      );
      for (const endpoint of allowedEndpoints) {
        try {
          if (new URL(endpoint).origin === parsed.origin) {
            return true;
          }
        } catch (_err) {
          // Ignore malformed configured storage endpoint
        }
      }
      return false;
    } catch (_err) {
      // Reject unparseable URL
      return false;
    }
  }

  @Post('upload')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Upload a binary file directly via multipart stream to library',
  })
  @ApiEnvelopeResponse(StorageUploadResponseDto, { status: HttpStatus.CREATED })
  async uploadLibraryFile(
    @CurrentUser('id') userId: string,
    @Req() req: FastifyRequest,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    if (!this.filesPort?.uploadFile) {
      throw new BadRequestException('Storage service is unavailable');
    }

    let buffer: Buffer | undefined;
    let filename = 'document.pdf';
    let mimeType = 'application/pdf';

    const partsFn = getProp(req, 'parts');
    if (typeof partsFn !== 'function') {
      throw new BadRequestException(
        'No binary file provided in multipart body',
      );
    }
    const rawParts: unknown = Reflect.apply(partsFn, req, []);
    if (isAsyncIterable(rawParts)) {
      for await (const part of rawParts) {
        if (isRecord(part) && part.type === 'file') {
          filename = getStringField(part, 'filename') || filename;
          mimeType = getStringField(part, 'mimetype') || mimeType;
          const partFile = part.file;
          if (isAsyncIterable(partFile)) {
            const chunks: Buffer[] = [];
            let totalBytes = 0;
            for await (const chunk of partFile) {
              const buf = Buffer.isBuffer(chunk)
                ? chunk
                : chunk instanceof Uint8Array
                  ? Buffer.from(chunk)
                  : Buffer.alloc(0);
              totalBytes += buf.length;
              if (totalBytes > MAX_LIBRARY_UPLOAD_BYTES) {
                throw new PayloadTooLargeException(
                  `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
                );
              }
              chunks.push(buf);
            }
            buffer = Buffer.concat(chunks, totalBytes);
          } else if (typeof part.toBuffer === 'function') {
            const rawBuf: unknown = await Reflect.apply(
              part.toBuffer,
              part,
              [],
            );
            if (Buffer.isBuffer(rawBuf)) {
              buffer = rawBuf;
              if (buffer.length > MAX_LIBRARY_UPLOAD_BYTES) {
                throw new PayloadTooLargeException(
                  `File size (${(buffer.length / (1024 * 1024)).toFixed(1)} MB) exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
                );
              }
            }
          }
        }
      }
    }

    if (!buffer) {
      throw new BadRequestException(
        'No binary file provided in multipart body',
      );
    }

    const isPdfDeclared =
      mimeType.toLowerCase().includes('application/pdf') ||
      filename.toLowerCase().endsWith('.pdf');
    if (isPdfDeclared && buffer.length >= 5) {
      const headerWindow = buffer
        .subarray(0, Math.min(1024, buffer.length))
        .toString('latin1');
      if (!headerWindow.includes('%PDF-')) {
        throw new BadRequestException(
          'Uploaded file does not have a valid %PDF- magic header',
        );
      }
    }

    const uploadResult = await this.filesPort.uploadFile({
      userId,
      spaceId,
      filename,
      mimeType,
      buffer,
    });

    return {
      success: true,
      ...uploadResult,
    };
  }

  @Delete('files/:fileId')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an unattached library upload' })
  async deleteUnattachedFile(
    @CurrentUser('id') userId: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ): Promise<void> {
    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const ownsBlob = await this.filesPort.verifyBlobOwnership?.({
      fileId,
      userId,
      spaceId,
    });
    if (!ownsBlob) {
      throw new NotFoundException(`Uploaded file ${fileId} not found`);
    }
    await this.filesPort.deleteFile(fileId, { spaceId });
  }

  @Post('attachments/presign')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Obtain presigned upload URL for direct S3 upload' })
  @ApiEnvelopeResponse(PresignUploadResponseDto)
  async presignUpload(
    @CurrentUser('id') userId: string,
    @Body() dto: PresignUploadDto,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.presignUpload) {
      throw new BadRequestException('Direct presigned upload unavailable');
    }

    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const mimeType = dto.mimeType || 'application/octet-stream';
    const sizeBytes = dto.sizeBytes ?? dto.size ?? 0;
    if (sizeBytes > MAX_LIBRARY_UPLOAD_BYTES) {
      throw new PayloadTooLargeException(
        `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      );
    }

    const res = await this.filesPort.presignUpload({
      userId,
      spaceId,
      filename: dto.filename,
      mimeType,
      sizeBytes,
      contentHash: dto.contentHash,
    });

    return {
      uploadUrl: res.uploadUrl || '',
      storageKey: res.storageKey,
      fileUuid: res.fileUuid || res.blob?.id || '',
      expiresIn: res.expiresIn,
      deduplicated: res.deduplicated,
      ...(res.blob
        ? {
            fileId: res.fileId || res.blob.id,
            url: res.url,
            filename: res.filename || res.cleanFilename,
            size: res.size ?? Number(res.blob.sizeBytes),
            mimeType: res.mimeType || mimeType,
          }
        : {}),
    };
  }

  @Post('attachments/presign/complete')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete and verify presigned S3 upload' })
  @ApiEnvelopeResponse(CompletePresignResponseDto)
  async completePresignedUpload(
    @CurrentUser('id') userId: string,
    @Body() dto: CompletePresignDto,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.completePresignedUpload) {
      throw new NotImplementedException(
        'Presigned upload completion is not supported by the active storage adapter',
      );
    }

    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const requestedSizeBytes = dto.sizeBytes ?? dto.size ?? 0;
    if (requestedSizeBytes > MAX_LIBRARY_UPLOAD_BYTES) {
      throw new PayloadTooLargeException(
        `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      );
    }
    const result = await this.filesPort.completePresignedUpload({
      storageKey: dto.storageKey,
      filename: dto.filename,
      mimeType: dto.mimeType,
      sizeBytes: requestedSizeBytes,
      contentHash: dto.contentHash,
      userId,
      spaceId,
    });
    if (result.size > MAX_LIBRARY_UPLOAD_BYTES) {
      await this.filesPort.deleteFile(result.fileId, { spaceId });
      throw new PayloadTooLargeException(
        `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      );
    }
    return {
      success: true,
      id: result.fileId,
      fileId: result.fileId,
      blobId: result.blobId,
      url: result.url,
      filename: result.filename,
      size: result.size,
      mimeType: result.mimeType,
      isDeduplicated: result.isDeduplicated,
    };
  }

  @Post('attachments/multipart/initiate')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate S3 multipart upload session' })
  @ApiEnvelopeResponse(InitiateMultipartResponseDto)
  async initiateMultipart(
    @CurrentUser('id') userId: string,
    @Body() dto: InitiateMultipartDto,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.initiateMultipart) {
      throw new BadRequestException('Multipart upload unavailable');
    }

    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    if (dto.totalSize > MAX_LIBRARY_UPLOAD_BYTES) {
      throw new PayloadTooLargeException(
        `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      );
    }

    const res = await this.filesPort.initiateMultipart({
      userId,
      spaceId,
      filename: dto.filename || 'document.bin',
      mimeType: dto.mimeType || 'application/octet-stream',
      totalSize: dto.totalSize,
      expectedHash: dto.expectedHash,
    });

    return {
      sessionId: res.sessionId,
      uploadId: res.uploadId,
      partSize: res.partSize,
      totalParts: res.totalParts,
      deduplicated: res.deduplicated,
      ...(res.blob
        ? {
            fileId: res.fileId || res.blob.id,
            url: res.url,
            filename: res.filename || res.cleanFilename,
            size: res.size ?? Number(res.blob.sizeBytes),
          }
        : {}),
    };
  }

  @Get('attachments/multipart/:sessionId/part-url')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({
    summary: 'Get presigned URL for specific S3 multipart chunk',
  })
  @ApiEnvelopeResponse(MultipartPartUrlResponseDto)
  async getMultipartPartUrl(
    @CurrentUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Query('partNumber') partNumberStr: string,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.getMultipartPartUrl) {
      throw new BadRequestException('Multipart part URL unavailable');
    }

    const partNumber = parseInt(partNumberStr, 10);
    if (isNaN(partNumber) || partNumber < 1) {
      throw new BadRequestException('Invalid partNumber query parameter');
    }

    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const partUrl = await this.filesPort.getMultipartPartUrl(
      sessionId,
      partNumber,
      { userId, spaceId },
    );
    return { partNumber, partUrl, uploadUrl: partUrl };
  }

  @Post('attachments/multipart/:sessionId/part-urls')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Batch generate presigned URLs for multiple S3 multipart chunks',
  })
  @ApiEnvelopeResponse(BatchMultipartPartUrlsResponseDto)
  async batchMultipartPartUrls(
    @CurrentUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: FilesBatchPartUrlsDto,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.presignMultipartParts) {
      throw new BadRequestException('Batch multipart part URL unavailable');
    }
    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const parts = await this.filesPort.presignMultipartParts(
      sessionId,
      dto.partNumbers,
      { userId, spaceId },
    );
    return { parts };
  }

  @Post('attachments/multipart/complete')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete S3 multipart upload session' })
  @ApiEnvelopeResponse(CompleteMultipartResponseDto)
  async completeMultipart(
    @CurrentUser('id') userId: string,
    @Body() dto: CompleteMultipartDto,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.completeMultipart) {
      throw new BadRequestException('Multipart completion unavailable');
    }

    const spaceId = this.requireResolvedSpace(resolvedSpaceId);

    const res = await this.filesPort.completeMultipart({
      sessionId: dto.sessionId,
      parts: dto.parts,
      actor: { userId, spaceId },
    });

    if (res.size > MAX_LIBRARY_UPLOAD_BYTES) {
      await this.filesPort.deleteFile(res.fileId, { spaceId });
      throw new PayloadTooLargeException(
        `File size exceeds the Library upload limit of ${MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      );
    }

    return {
      fileId: res.fileId,
      blobId: res.blobId,
      url: res.url,
      filename: res.filename,
      size: res.size,
      mimeType: res.mimeType,
    };
  }

  @Delete('attachments/multipart/:sessionId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Abort S3 multipart upload session' })
  @ApiEnvelopeResponse(AttachmentSuccessResponseDto)
  async abortMultipart(
    @CurrentUser('id') userId: string,
    @Param('sessionId') sessionId: string,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    if (!this.filesPort?.abortMultipart) {
      throw new NotImplementedException(
        'Multipart upload abort is not supported by the active storage adapter',
      );
    }
    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    await this.filesPort.abortMultipart(sessionId, {
      userId,
      spaceId,
    });
    return { success: true };
  }

  private parseByteRangeHeader(
    rangeHeader?: string | string[],
  ): { start: number; end?: number } | undefined {
    const rawHeader = Array.isArray(rangeHeader) ? rangeHeader[0] : rangeHeader;
    if (
      rawHeader &&
      typeof rawHeader === 'string' &&
      /^bytes=\d+-\d*$/.test(rawHeader)
    ) {
      const parts = rawHeader.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : undefined;
      if (!isNaN(start) && start >= 0) {
        return end !== undefined && !isNaN(end) && end >= start
          ? { start, end }
          : { start };
      }
    }
    return undefined;
  }

  @Get('files/:fileId/content')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Stream binary content directly by fileId' })
  async streamLibraryFile(
    @CurrentUser('id') userId: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Res() res: FastifyReply,
    @ResolvedSpace() resolvedSpaceId: string | null,
    @Req() req?: FastifyRequest,
  ) {
    const effectiveSpaceId = this.requireResolvedSpace(resolvedSpaceId);
    if (!this.filesPort) {
      throw new NotFoundException('Storage port unavailable');
    }

    const hasActiveAttachment =
      typeof this.attachmentsService?.hasActiveAttachmentForFileInSpace ===
      'function'
        ? await this.attachmentsService.hasActiveAttachmentForFileInSpace(
            fileId,
            userId,
            effectiveSpaceId,
          )
        : false;
    if (!hasActiveAttachment) {
      const hasBlobOwnership =
        typeof this.filesPort.verifyBlobOwnership === 'function'
          ? await this.filesPort.verifyBlobOwnership({
              fileId,
              userId,
              spaceId: effectiveSpaceId,
            })
          : false;
      if (!hasBlobOwnership) {
        throw new ForbiddenException(
          'You do not have access to this file in the requested space',
        );
      }
    }

    const range = this.parseByteRangeHeader(req?.headers?.range);
    return this.streamOwnedBlob({
      res,
      fileId,
      userId,
      spaceId: effectiveSpaceId,
      range,
    });
  }

  private isRangeOutOfBoundsError(err: unknown): boolean {
    if (err instanceof RangeError) return true;
    const code =
      typeof err === 'object' && err !== null && 'Code' in err
        ? String((err as { Code?: unknown }).Code)
        : typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
    if (code === 'ERR_OUT_OF_RANGE' || code === 'InvalidRange') return true;
    const msg = err instanceof Error ? err.message : String(err);
    return (
      msg.includes('ERR_OUT_OF_RANGE') ||
      msg.includes('InvalidRange') ||
      msg.includes('"start" must be <= "end"')
    );
  }

  private sendRangeNotSatisfiable(res: FastifyReply, totalSize: number) {
    res.status(416);
    res.header('Content-Range', `bytes */${totalSize}`);
    return res.send();
  }

  private async streamOwnedBlob(params: {
    res: FastifyReply;
    fileId: string;
    userId: string;
    spaceId: string;
    range?: { start: number; end?: number };
    preferredFilename?: string;
    fallbackMimeType?: string;
  }) {
    const {
      res,
      fileId,
      userId,
      spaceId,
      range,
      preferredFilename,
      fallbackMimeType,
    } = params;
    if (!this.filesPort) {
      throw new NotFoundException('Storage port unavailable');
    }

    if (range && this.filesPort.findBlobById) {
      const blob = await this.filesPort.findBlobById(fileId);
      if (blob) {
        const totalSize = Number(blob.sizeBytes);
        if (totalSize <= 0 || range.start >= totalSize) {
          return this.sendRangeNotSatisfiable(res, totalSize);
        }
      }
    }

    if (this.filesPort.getOwnedFileStream) {
      try {
        const fileRecord = (await this.filesPort.getOwnedFileStream({
          fileId,
          userId,
          spaceId,
          ...(range ? { range } : {}),
        })) as {
          stream: NodeJS.ReadableStream;
          mimeType: string;
          size: number;
          filename: string;
          contentRange?: string;
          isPartial?: boolean;
        };

        return this.sendAttachmentPayload(res, {
          content: fileRecord.stream,
          filename: preferredFilename || fileRecord.filename,
          size: fileRecord.size,
          mimeType: fileRecord.mimeType || fallbackMimeType,
          contentRange: fileRecord.contentRange,
          isPartial: fileRecord.isPartial ?? Boolean(fileRecord.contentRange),
        });
      } catch (err: unknown) {
        if (range && this.isRangeOutOfBoundsError(err)) {
          const blob = this.filesPort.findBlobById
            ? await this.filesPort.findBlobById(fileId).catch(() => null)
            : null;
          return this.sendRangeNotSatisfiable(
            res,
            blob ? Number(blob.sizeBytes) : 0,
          );
        }
        throw err;
      }
    }

    if (this.filesPort.readOwnedFile) {
      const fileRecord = await this.filesPort.readOwnedFile({
        fileId,
        userId,
        spaceId,
      });

      let bufferContent = fileRecord.buffer;
      let contentRange: string | undefined;
      let isPartial = false;
      const totalSize = fileRecord.size || bufferContent.length;

      if (range) {
        if (totalSize <= 0 || range.start >= totalSize) {
          return this.sendRangeNotSatisfiable(res, totalSize);
        }
        const start = range.start;
        const end =
          range.end !== undefined && range.end >= 0
            ? Math.min(range.end, totalSize - 1)
            : totalSize - 1;
        if (start > end) {
          return this.sendRangeNotSatisfiable(res, totalSize);
        }
        bufferContent = bufferContent.subarray(start, end + 1);
        contentRange = `bytes ${start}-${end}/${totalSize}`;
        isPartial = true;
      }

      return this.sendAttachmentPayload(res, {
        content: bufferContent,
        filename: preferredFilename || fileRecord.filename,
        size: isPartial ? bufferContent.length : totalSize,
        mimeType: fileRecord.mimeType || fallbackMimeType,
        contentRange,
        isPartial,
      });
    }

    throw new NotFoundException('Storage port read capability unavailable');
  }

  @Get('attachments/:attachmentId/presigned-url')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get direct S3 presigned URL for downloading attachment',
  })
  @ApiEnvelopeResponse(PresignedDownloadUrlResponseDto)
  async getAttachmentPresignedUrl(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @ResolvedSpace() resolvedSpaceId: string | null,
  ) {
    const spaceId = this.requireResolvedSpace(resolvedSpaceId);
    const { attachment } = await this.attachmentsService.getItemAttachment(
      userId,
      undefined,
      attachmentId,
      spaceId,
    );

    if (!attachment) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }

    if (attachment.fileId && this.filesPort?.getPresignedDownloadUrl) {
      const isHtml =
        attachment.mimeType === 'text/html' ||
        (attachment.filename || '').toLowerCase().endsWith('.html');
      const resolvedFilename =
        attachment.filename || (isHtml ? 'snapshot.html' : 'attachment.pdf');
      const presignedUrl = await this.filesPort.getPresignedDownloadUrl(
        attachment.fileId,
        { expiresInSeconds: 3600, filename: resolvedFilename },
      );
      return {
        url: presignedUrl,
        expiresIn: 3600,
        filename: resolvedFilename,
        mimeType: isHtml
          ? 'application/octet-stream'
          : attachment.mimeType || 'application/pdf',
      };
    }

    if (attachment.url) {
      const trimmedUrl = attachment.url.trim();
      if (!this.isTrustedRedirectUrl(trimmedUrl)) {
        throw new BadRequestException(
          'External or untrusted attachment URL cannot be issued as a presigned storage URL',
        );
      }
      return {
        url: trimmedUrl,
        expiresIn: 3600,
        filename: attachment.filename || 'attachment.pdf',
        mimeType: attachment.mimeType || 'application/pdf',
      };
    }

    throw new BadRequestException(
      'Presigned download URL unavailable for this attachment',
    );
  }

  @Get('attachments/:attachmentId/content')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Stream attachment binary content with byte-range support',
  })
  async streamAttachmentContent(
    @CurrentUser('id') userId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @ResolvedSpace() resolvedSpaceId: string | null,
    @Query('itemId', new ParseUUIDPipe({ optional: true })) itemId?: string,
  ) {
    const effectiveSpaceId = this.requireResolvedSpace(resolvedSpaceId);
    const { attachment } = await this.attachmentsService.getItemAttachment(
      userId,
      itemId,
      attachmentId,
      effectiveSpaceId,
    );

    if (!attachment) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }

    if (attachment.fileId && this.filesPort) {
      const range = this.parseByteRangeHeader(req?.headers?.range);
      return this.streamOwnedBlob({
        res,
        fileId: attachment.fileId,
        userId,
        spaceId: effectiveSpaceId,
        range,
        preferredFilename: attachment.filename || 'attachment.pdf',
        fallbackMimeType: attachment.mimeType,
      });
    }

    if (attachment.url) {
      const trimmedUrl = attachment.url.trim();
      if (!this.isTrustedRedirectUrl(trimmedUrl)) {
        throw new BadRequestException(
          'Redirecting to untrusted external attachment URLs is forbidden',
        );
      }
      return res.redirect(trimmedUrl, 302);
    }

    throw new NotFoundException(
      'No content stream available for this attachment',
    );
  }

  private static readonly DANGEROUS_MIME_TYPES = new Set<string>([
    'text/html',
    'application/xhtml+xml',
    'image/svg+xml',
    'application/javascript',
    'text/javascript',
  ]);

  private sendAttachmentPayload(
    res: FastifyReply,
    payload: {
      content: Buffer | Uint8Array | NodeJS.ReadableStream | string;
      filename: string;
      size: number;
      mimeType?: string;
      contentRange?: string;
      isPartial?: boolean;
    },
  ) {
    const rawMimeType = (payload.mimeType || 'application/pdf').trim();
    const baseMimeType = rawMimeType.split(';')[0].trim().toLowerCase();
    const isDangerousMime =
      AttachmentStorageController.DANGEROUS_MIME_TYPES.has(baseMimeType);
    const dispositionType = isDangerousMime ? 'attachment' : 'inline';

    res.header('Content-Type', rawMimeType);
    res.header('X-Content-Type-Options', 'nosniff');
    res.header(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox",
    );
    res.header(
      'Content-Disposition',
      `${dispositionType}; filename="${encodeURIComponent(payload.filename)}"`,
    );
    res.header('Accept-Ranges', 'bytes');
    res.header('Cache-Control', 'private, max-age=3600');
    res.header('Vary', 'Authorization, Range');

    let contentLength = payload.size;
    if (payload.isPartial || payload.contentRange) {
      res.status(206);
      if (payload.contentRange) {
        res.header('Content-Range', payload.contentRange);
        const rangeMatch = payload.contentRange.match(
          /^bytes\s+(\d+)-(\d+)\//i,
        );
        if (rangeMatch?.[1] !== undefined && rangeMatch?.[2] !== undefined) {
          const start = parseInt(rangeMatch[1], 10);
          const end = parseInt(rangeMatch[2], 10);
          if (!isNaN(start) && !isNaN(end) && end >= start) {
            contentLength = end - start + 1;
          }
        }
      }
    }

    res.header('Content-Length', contentLength);
    return res.send(payload.content);
  }
}

import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  Res,
  HttpStatus,
  HttpCode,
  BadRequestException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { FastifyRequest, FastifyReply } from 'fastify';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import {
  resolveActiveProjectId,
  resolvePageControllerCoordinates,
} from '@/modules/pages/core';
import {
  ApiEnvelopeResponse,
  UserRateLimit,
  UserRateLimitGuard,
  isUuid,
} from '@/core';

import { ExportService } from './services/export.service';
import { ImportService } from './services/import.service';
import { ConvertService } from './services/convert.service';

import { ExportDocumentDto, ExportZipQueryDto } from './dto/export.dto';
import { PageImportSummaryResponseDto, ImportUrlDto } from './dto/import.dto';
import {
  ExportedDocumentResponseDto,
  ImportFromUrlResponseDto,
} from './dto/export-import-response.dto';

async function readUploadPayload(
  req: FastifyRequest,
  defaultFileName: string,
  errorMessage: string,
): Promise<{ buffer: Buffer; filename: string }> {
  const multipartReq = req as FastifyRequest & {
    isMultipart?: () => boolean;
    file?: () => Promise<
      { filename?: string; toBuffer: () => Promise<Buffer> } | undefined
    >;
  };
  const isMultipart =
    typeof multipartReq.isMultipart === 'function'
      ? multipartReq.isMultipart()
      : Boolean(multipartReq.isMultipart);

  if (isMultipart && typeof multipartReq.file === 'function') {
    const part = await multipartReq.file();
    if (!part) {
      throw new BadRequestException('No file found in multipart upload.');
    }
    return {
      buffer: await part.toBuffer(),
      filename: part.filename || defaultFileName,
    };
  }

  if (Buffer.isBuffer(req.body)) {
    return { buffer: req.body, filename: defaultFileName };
  }

  if (
    typeof req.body === 'object' &&
    req.body !== null &&
    'buffer' in req.body
  ) {
    const bodyWithBuffer = req.body as {
      buffer?: unknown;
      filename?: string;
    };
    if (Buffer.isBuffer(bodyWithBuffer.buffer)) {
      return {
        buffer: bodyWithBuffer.buffer,
        filename:
          typeof bodyWithBuffer.filename === 'string'
            ? bodyWithBuffer.filename
            : defaultFileName,
      };
    }
  }

  throw new BadRequestException(errorMessage);
}

function resolveRequestUserId(req?: unknown): string | null {
  const user = (
    req as { user?: { sub?: string; id?: string; userId?: string } } | undefined
  )?.user;
  return user?.sub || user?.id || user?.userId || null;
}

function resolveExplicitPageId(
  queryPageId?: string,
  req?: unknown,
): string | undefined {
  const cleanQuery = queryPageId?.trim();
  if (cleanQuery) return cleanQuery;
  const reqPageId = (req as { resolvedPageId?: unknown } | undefined)
    ?.resolvedPageId;
  if (typeof reqPageId === 'string' && reqPageId.trim()) {
    return reqPageId.trim();
  }
  return undefined;
}

@ApiTags('Pages - Export & Import')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ExportImportController {
  constructor(
    private readonly exportService: ExportService,
    private readonly importService: ImportService,
    private readonly convertService: ConvertService,
  ) {}

  @Get('spaces/:spaceId/pages/export/zip')
  @RequirePermission(Permission.DOCUMENT_READ)
  @ApiOperation({
    summary: 'Export complete page workspace as a PKZIP archive',
  })
  public async exportProjectZip(
    @Param('spaceId') routeSpaceId: string,
    @Query() query: ExportZipQueryDto,
    @Res() res: FastifyReply,
    @Query('pageId') queryPageId?: string,
    @ResolvedSpace() authorizedSpace?: string | { id?: string },
    @Req() req?: FastifyRequest,
  ): Promise<void> {
    const explicitPageId = resolveExplicitPageId(
      queryPageId ?? query?.pageId,
      req,
    );
    const { spaceId, pageId } = resolvePageControllerCoordinates(
      { spaceId: routeSpaceId },
      authorizedSpace,
      explicitPageId,
      req,
    );
    const resolvedPageId =
      explicitPageId || (pageId && isUuid(pageId) ? pageId : undefined);
    const effectiveQuery = resolvedPageId
      ? { ...query, pageId: resolvedPageId }
      : query;
    const result = await this.exportService.exportProjectZipStream(
      spaceId,
      effectiveQuery,
    );
    const filename = `${result.projectName}.zip`;

    res.header('Content-Type', 'application/zip');
    res.header(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(filename)}"`,
    );

    if ('raw' in res && res.raw) {
      return res.send(result.zipStream);
    }

    const chunks: Buffer[] = [];
    for await (const chunk of result.zipStream) {
      chunks.push(Buffer.from(chunk));
    }
    const fullBuffer = Buffer.concat(chunks);
    res.header('Content-Length', fullBuffer.length.toString());
    return res.send(fullBuffer);
  }

  @Post('spaces/:spaceId/pages/import/zip')
  @UseGuards(UserRateLimitGuard)
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @UserRateLimit('import')
  @ApiOperation({
    summary: 'Import an existing LaTeX project from an uploaded ZIP archive',
  })
  @ApiResponse({ status: 201, type: PageImportSummaryResponseDto })
  public async importProjectZip(
    @Param('spaceId') routeSpaceId: string,
    @Req() req: FastifyRequest,
    @Query('preferredRootDoc') preferredRootDoc?: string,
    @Query('pageId') queryPageId?: string,
    @ResolvedSpace() authorizedSpace?: string | { id?: string },
  ): Promise<PageImportSummaryResponseDto> {
    const explicitPageId = resolveExplicitPageId(queryPageId, req);
    const { spaceId } = resolvePageControllerCoordinates(
      { spaceId: routeSpaceId },
      authorizedSpace,
      explicitPageId,
      req,
    );
    const userId = resolveRequestUserId(req);
    const { buffer: zipBuffer, filename } = await readUploadPayload(
      req,
      'archive.zip',
      'Expected ZIP archive binary payload or multipart form data.',
    );

    return this.importService.importProjectZip(
      spaceId,
      zipBuffer,
      userId,
      preferredRootDoc,
      explicitPageId,
      {
        fileName: filename,
        createNewPage: !explicitPageId,
      },
    );
  }

  @Post('spaces/:spaceId/pages/import/convert')
  @UseGuards(UserRateLimitGuard)
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @UserRateLimit('import')
  @ApiOperation({
    summary:
      'Convert and import a Word (.docx) or Markdown (.md) document into the project',
  })
  @ApiResponse({ status: 201, type: PageImportSummaryResponseDto })
  public async convertDocument(
    @Param('spaceId') routeSpaceId: string,
    @Req() req: FastifyRequest,
    @Query('format') format?: 'docx' | 'md',
    @Query('pageId') queryPageId?: string,
    @ResolvedSpace() authorizedSpace?: string | { id?: string },
  ): Promise<PageImportSummaryResponseDto> {
    const explicitPageId = resolveExplicitPageId(queryPageId, req);
    const { spaceId } = resolvePageControllerCoordinates(
      { spaceId: routeSpaceId },
      authorizedSpace,
      explicitPageId,
      req,
    );
    const userId = resolveRequestUserId(req);
    const { buffer: fileBuffer, filename: fileName } = await readUploadPayload(
      req,
      'document.docx',
      'Expected document binary payload or multipart form data.',
    );

    return this.convertService.convertDocument({
      projectId: spaceId,
      fileBuffer,
      fileName,
      format,
      userId,
      pageId: explicitPageId,
      createNewPage: !explicitPageId,
    });
  }

  @Post('spaces/:spaceId/pages/docs/:pageId/export')
  @RequirePermission(Permission.DOCUMENT_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Export single page document in requested format' })
  @ApiEnvelopeResponse(ExportedDocumentResponseDto)
  public async exportDocument(
    @Param('pageId') pageId: string,
    @Body() body?: ExportDocumentDto,
    @Query('format') queryFormat?: string,
    @Query('includeChildren') queryIncludeChildren?: string,
    @ResolvedSpace() project?: string | { id: string; spaceId?: string } | null,
    @Req() req?: FastifyRequest,
  ) {
    const effectivePageId =
      pageId?.trim() || resolveExplicitPageId(undefined, req) || pageId;
    const resolvedSpace =
      resolveActiveProjectId(project) ||
      (req as { resolvedSpaceId?: string } | undefined)?.resolvedSpaceId ||
      null;
    return this.convertService.exportSingleDocument({
      pageId: effectivePageId,
      format: body?.format || queryFormat,
      includeChildren: body?.includeChildren ?? queryIncludeChildren,
      project: resolvedSpace,
    });
  }

  @Post('spaces/:spaceId/pages/import/url')
  @UseGuards(UserRateLimitGuard)
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @UserRateLimit('import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Import file from remote URL into page workspace' })
  @ApiEnvelopeResponse(ImportFromUrlResponseDto)
  public async importFromUrl(
    @Param('spaceId') routeSpaceId: string,
    @Body() dto: ImportUrlDto,
    @Req() req?: FastifyRequest,
    @ResolvedSpace() authorizedSpace?: string | { id?: string } | null,
  ) {
    const explicitPageId = resolveExplicitPageId(dto.pageId, req);
    const { spaceId, pageId } = resolvePageControllerCoordinates(
      { spaceId: routeSpaceId },
      authorizedSpace,
      explicitPageId,
      req,
    );
    const resolvedPageId =
      explicitPageId || (pageId && isUuid(pageId) ? pageId : undefined);
    const userId = resolveRequestUserId(req) ?? undefined;
    return this.importService.importFromUrl(
      spaceId,
      dto.url,
      dto.filename,
      resolvedPageId,
      userId,
    );
  }
}

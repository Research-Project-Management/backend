import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  ExportLibraryDto,
  ExportByKeysDto,
} from '@/modules/library/citation/dto/citation.dto';
import {
  ExportAnnotatedPdfResponseDto,
  ExportLibraryResponseDto,
  ExportByKeysResponseDto,
  ExportBundleResponseDto,
} from '@/modules/library/citation/dto/exports-response.dto';
import { ExportFormatType } from '@/modules/library/citation/types/citation.types';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { ApiEnvelopeResponse } from '@/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExportsService } from '@/modules/library/citation/services/exports.service';

@ApiTags('Library Exports')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/exports')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ExportsController {
  constructor(private readonly exportsService: ExportsService) {}

  @Get('items/:itemId/annotated-pdf')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({ summary: 'Export item PDF with embedded annotations' })
  @ApiEnvelopeResponse(ExportAnnotatedPdfResponseDto)
  async exportAnnotatedPdf(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
    @Query('attachmentId') attachmentId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      routeProjectId || queryProjectId,
    );
    return this.exportsService.exportAnnotatedItemPdf(
      userId,
      itemId,
      undefined,
      effectiveProjectId,
      attachmentId,
    );
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({
    summary: 'Export library items in requested citation format',
  })
  @ApiEnvelopeResponse(ExportLibraryResponseDto, { status: HttpStatus.CREATED })
  async exportLibrary(
    @CurrentUser('id') userId: string,
    @Body() dto: ExportLibraryDto,
    @Param('spaceId') routeProjectId?: string,
  ) {
    if (routeProjectId !== undefined) {
      dto.spaceId = normalizeProjectSpaceId(routeProjectId);
    }
    return this.exportsService.exportLibrary(userId, dto);
  }

  @Post('by-keys')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({ summary: 'Export citations filtered by citation keys' })
  @ApiEnvelopeResponse(ExportByKeysResponseDto, { status: HttpStatus.CREATED })
  async exportCitationsBibtex(
    @CurrentUser('id') userId: string,
    @Body() body: ExportByKeysDto,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      routeProjectId || body.spaceId || queryProjectId,
    );
    const result = await this.exportsService.exportByCitationKeys(
      userId,
      body.keys || [],
      effectiveProjectId,
      body.format || 'bibtex',
    );
    return {
      ...result,
      itemCount: result.itemCount ?? result.count,
      filename: result.filename ?? 'references.bib',
      bibtex: result.content,
    };
  }

  @Get()
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({
    summary: 'Export library items in requested citation format (GET)',
  })
  @ApiEnvelopeResponse(ExportLibraryResponseDto)
  async exportLibraryGet(
    @CurrentUser('id') userId: string,
    @Param('spaceId') routeProjectId?: string,
    @Query('format') format?: ExportFormatType,
    @Query('collectionId') collectionIdQuery?: string,
    @Query('tagId') tagId?: string,
    @Query('spaceId') projectIdQuery?: string,
    @Query('includeNotes') includeNotesQuery?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      routeProjectId || projectIdQuery,
    );
    const effectiveFormat = format || 'bibtex';
    const includeNotes =
      includeNotesQuery === 'false' || includeNotesQuery === '0'
        ? false
        : undefined;
    const queryDto = Object.assign(new ExportLibraryDto(), {
      format: effectiveFormat,
      collectionId: collectionIdQuery,
      tagId,
      spaceId: effectiveProjectId,
      ...(includeNotes !== undefined ? { includeNotes } : {}),
    });

    const result = await this.exportsService.exportLibrary(userId, queryDto);

    return {
      ...result,
      bibtex: result.content,
      total: result.itemCount,
      filename: result.filename,
    };
  }

  @Get(':collectionId/export-bundle')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({
    summary: 'Export collection bibliography and attachment bundle',
  })
  @ApiEnvelopeResponse(ExportBundleResponseDto)
  async getCollectionBundle(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    return this.exportsService.exportBundle(
      userId,
      collectionId,
      normalizeProjectSpaceId(routeProjectId || queryProjectId),
    );
  }
}

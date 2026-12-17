import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Headers,
  NotFoundException,
  BadRequestException,
  Optional,
  Inject,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiResponse,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  normalizeProjectSpaceId,
  INGESTION_FACADE,
  IIngestionFacade,
} from '@/modules/library/core';
import {
  ParseCitationsDto,
  ReResolveMetadataDto,
  TypeConversionPreviewDto,
  TypeConversionDto,
  LinkItemsDto,
  MarkMyPublicationDto,
} from '@/modules/library/catalog/dto/items.dto';
import { LibraryItemResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';
import {
  ItemEnvelopeMutationResponseDto,
  ItemFulltextEnvelopeDto,
  ItemRelationsResponseDto,
  LinkItemsResponseDto,
  ParseCitationsResponseDto,
  ReindexItemResponseDto,
  TypeConversionPreviewEnvelopeDto,
  TypeConversionResultEnvelopeDto,
  UnlinkItemsResponseDto,
} from '@/modules/library/catalog/dto/saved-search-curation-response.dto';
import { ItemService } from '@/modules/library/catalog/services/items.service';
import { ItemCurationService } from '@/modules/library/catalog/services/curation.service';
import {
  ItemFulltextService,
  ItemRelationsService,
} from '@/modules/library/catalog/services/relations.service';
import { ItemTypeConversionService } from '@/modules/library/catalog/services/type-conversion.service';

@ApiTags('Library Items - Curation & Enrichment')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/items')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ItemCurationController {
  constructor(
    protected readonly itemService: ItemService,
    protected readonly curationService: ItemCurationService,
    protected readonly fulltextService: ItemFulltextService,
    protected readonly typeConversionService: ItemTypeConversionService,
    @Optional()
    @Inject(INGESTION_FACADE)
    protected readonly ingestionFacade: IIngestionFacade | undefined,
    protected readonly relationsService: ItemRelationsService,
  ) {}

  @Post(':id/re-resolve')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary:
      'Re-resolve metadata on demand for an item from Open Academic Mirrors',
  })
  @ApiEnvelopeResponse(LibraryItemResponseDto, { status: HttpStatus.CREATED })
  async reResolveMetadata(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() body: ReResolveMetadataDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!this.ingestionFacade || !this.ingestionFacade.reResolveMetadata) {
      throw new BadRequestException(
        'Ingestion service is not available for metadata re-resolution',
      );
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || body?.spaceId,
    );
    return this.ingestionFacade.reResolveMetadata(
      userId,
      id,
      body,
      effectiveProjectId,
    );
  }

  @Post('citations/parse')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary:
      'Parse raw unformatted citation strings via in-process citation parser',
  })
  @ApiEnvelopeResponse(ParseCitationsResponseDto, {
    status: HttpStatus.CREATED,
  })
  async parseCitations(@Body() dto: ParseCitationsDto) {
    const rawCitations = dto.citations || dto.rawCitations || '';
    const references = await this.curationService.parseCitations(rawCitations);
    return {
      success: true,
      count: references.length,
      references,
      citations: references,
    };
  }

  @Get(':id/fulltext')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get fulltext of an item' })
  @ApiOkResponse({ type: ItemFulltextEnvelopeDto })
  async getFulltext(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('attachmentId') attachmentId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const fulltext = attachmentId
      ? await this.fulltextService.getFulltext(
          userId,
          id,
          projectId,
          attachmentId,
        )
      : await this.fulltextService.getFulltext(userId, id, projectId);
    const response = { success: true, ...fulltext, data: fulltext };
    Object.defineProperty(response, 'data', {
      value: fulltext,
      enumerable: false,
      configurable: true,
    });
    return response;
  }

  @Post(':id/reindex')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Reindex a library item' })
  @ApiEnvelopeResponse(ReindexItemResponseDto, { status: HttpStatus.CREATED })
  async reindexItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.itemService.reindexItem(userId, id, projectId);
  }

  @Post(':id/convert-type/preview')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Preview type conversion of an item' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: TypeConversionPreviewEnvelopeDto,
  })
  async previewTypeConversion(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() body: TypeConversionPreviewDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const item = await this.itemService.getItem(userId, id, projectId);
    if (!item) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    const resolvedTargetType =
      body?.targetType || body?.targetItemType || 'journalArticle';
    const preview = this.typeConversionService.previewTypeConversion(
      item,
      resolvedTargetType,
      {
        retainUnmappedInExtra: body?.retainUnmappedInExtra ?? true,
      },
    );
    return { success: true, preview, data: preview };
  }

  @Post(':id/convert-type')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Convert item type' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: TypeConversionResultEnvelopeDto,
  })
  async convertItemType(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
    @Body() body?: TypeConversionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    let expectedVersion: number | undefined;
    if (body?.expectedVersion !== undefined) {
      expectedVersion = body.expectedVersion;
    } else if (ifMatch) {
      const cleaned = ifMatch
        .trim()
        .replace(/^W\//i, '')
        .replace(/["']/g, '')
        .trim();
      const parsed = Number(cleaned);
      if (!cleaned || !Number.isInteger(parsed) || parsed < 0) {
        throw new BadRequestException('Invalid expectedVersion');
      }
      expectedVersion = parsed;
    }

    const resolvedTargetType =
      body?.targetType || body?.targetItemType || 'journalArticle';
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const result = await this.typeConversionService.convertItemType(
      userId,
      id,
      resolvedTargetType,
      {
        expectedVersion,
        retainUnmappedInExtra: body?.retainUnmappedInExtra ?? true,
      },
      projectId,
    );

    return {
      success: true,
      data: result.item,
      item: result.item,
      conversionReport: result.conversionReport,
    };
  }

  @Get(':id/relations')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get related items' })
  @ApiEnvelopeResponse(ItemRelationsResponseDto)
  async getRelatedItems(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.relationsService.getRelatedItems(userId, id, projectId);
  }

  @Post(':id/relations')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Link items together' })
  @ApiEnvelopeResponse(LinkItemsResponseDto, { status: HttpStatus.CREATED })
  async linkItems(
    @Param('id') id: string,
    @Body() body: LinkItemsDto,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.relationsService.linkItems(userId, id, body, projectId);
  }

  @Delete(':id/relations/:targetId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Unlink items' })
  @ApiEnvelopeResponse(UnlinkItemsResponseDto)
  async unlinkItems(
    @Param('id') id: string,
    @Param('targetId') targetItemId: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.relationsService.unlinkItems(
      userId,
      id,
      targetItemId,
      projectId,
    );
  }

  @Post(':id/my-publication')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Mark an item as my publication' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: ItemEnvelopeMutationResponseDto,
  })
  async markMyPublication(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() body?: MarkMyPublicationDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || body?.spaceId,
    );
    const options = {
      ...(body?.contributorId !== undefined
        ? { contributorId: body.contributorId }
        : {}),
      ...(body?.isPublic !== undefined ? { isPublic: body.isPublic } : {}),
      ...(body?.openAccessLicense !== undefined
        ? { openAccessLicense: body.openAccessLicense }
        : {}),
      ...(body?.includeAttachments !== undefined
        ? { includeAttachments: body.includeAttachments }
        : {}),
      ...(body?.includeNotes !== undefined
        ? { includeNotes: body.includeNotes }
        : {}),
      ...(body?.authorshipConfirmed !== undefined
        ? { authorshipConfirmed: body.authorshipConfirmed }
        : {}),
      ...(projectId ? { projectId } : {}),
    };
    const item =
      Object.keys(options).length > 0
        ? await this.itemService.setMyPublication(userId, id, true, options)
        : await this.itemService.setMyPublication(userId, id, true);
    return { success: true, data: item, item };
  }

  @Delete(':id/my-publication')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Unmark an item as my publication' })
  @ApiOkResponse({ type: ItemEnvelopeMutationResponseDto })
  async unmarkMyPublication(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const item = projectId
      ? await this.itemService.setMyPublication(userId, id, false, {
          projectId,
        })
      : await this.itemService.setMyPublication(userId, id, false);
    return { success: true, data: item, item };
  }
}

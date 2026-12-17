import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  NotFoundException,
  BadRequestException,
  Header,
  HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import { CitationService } from '@/modules/library/citation/services/citation.service';
import {
  FormatCitationDto,
  FormatBatchCitationDto,
} from '@/modules/library/citation/dto/citation.dto';
import {
  CitationStyleSummaryResponseDto,
  SearchCitationStylesResponseDto,
  CslStyleMetadataResponseDto,
  FormattedCitationResponseDto,
  FormatCitationBatchResponseDto,
  ResolveAcademicQueryResponseDto,
  SearchCrossRefResponseDto,
  FormatItemBatchResponseDto,
} from '@/modules/library/citation/dto/citation-response.dto';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { ApiEnvelopeResponse } from '@/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

@ApiTags('Library Citation')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/citation')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class CitationController {
  constructor(private readonly citationService: CitationService) {}

  @Get('styles')
  @RequirePermission(Permission.LIBRARY_READ)
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'Get list of supported CSL citation styles' })
  @ApiEnvelopeResponse(CitationStyleSummaryResponseDto, { isArray: true })
  getStyles() {
    return this.citationService.getAvailableStyles();
  }

  /**
   * Search across the 10,000+ official CSL Style repository.
   */
  @Get('styles/search')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Search available and custom CSL citation styles' })
  @ApiEnvelopeResponse(SearchCitationStylesResponseDto)
  async searchStyles(
    @CurrentUser('id') userId: string,
    @Query('q') query?: string,
    @Query('limit') limit?: string,
    @Param('spaceId') spaceId?: string,
  ) {
    const parsedLimit = limit ? parseInt(limit, 10) : 30;
    const numLimit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 200)
        : 30;
    const effectiveProjectId = normalizeProjectSpaceId(spaceId);
    const resolvedSpaceId = effectiveProjectId || userId;
    const styles = await this.citationService.searchStyles(
      query || '',
      numLimit,
      resolvedSpaceId,
    );
    return {
      total: styles.length,
      styles,
    };
  }

  /**
   * Upload and register a custom CSL XML stylesheet.
   */
  @Post('styles/custom')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Upload and register a custom CSL XML stylesheet' })
  @ApiEnvelopeResponse(CslStyleMetadataResponseDto, {
    status: HttpStatus.CREATED,
  })
  async uploadCustomStyle(
    @CurrentUser('id') userId: string,
    @Body('xml') xml: string,
    @Body('title') title?: string,
    @Param('spaceId') spaceId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(spaceId);
    const resolvedSpaceId = effectiveProjectId || userId;
    return this.citationService.registerCustomStyle(
      xml,
      title,
      resolvedSpaceId,
      userId,
    );
  }

  /**
   * Format a raw item object (not persisted) into a citation string.
   * Use GET /citation/items/:itemId/citation for persisted items.
   */
  @Post('format')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({ summary: 'Format a single citation item using a CSL style' })
  @ApiEnvelopeResponse(FormattedCitationResponseDto, {
    status: HttpStatus.CREATED,
  })
  format(
    @CurrentUser('id') userId: string,
    @Body() dto: FormatCitationDto,
    @Param('spaceId') spaceId?: string,
  ) {
    const resolvedSpaceId = normalizeProjectSpaceId(spaceId) || userId;
    const hasContext = Boolean(
      dto.locator ||
      dto.label ||
      dto.prefix ||
      dto.suffix ||
      dto.suppressAuthor,
    );
    return this.citationService.formatItemAsync(
      dto.item,
      dto.styleId || 'apa-7th',
      dto.index || 1,
      hasContext
        ? {
            locator: dto.locator,
            label: dto.label,
            prefix: dto.prefix,
            suffix: dto.suffix,
            suppressAuthor: dto.suppressAuthor,
          }
        : undefined,
      resolvedSpaceId,
    );
  }

  @Post('batch')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({
    summary: 'Format a batch of citation items into bibliography text and HTML',
  })
  @ApiEnvelopeResponse(FormatCitationBatchResponseDto, {
    status: HttpStatus.CREATED,
  })
  formatBatch(
    @CurrentUser('id') userId: string,
    @Body() dto: FormatBatchCitationDto,
    @Param('spaceId') spaceId?: string,
  ) {
    const resolvedSpaceId = normalizeProjectSpaceId(spaceId) || userId;
    return this.citationService.formatBatchAsync(
      dto.items || [],
      dto.styleId || 'apa-7th',
      resolvedSpaceId,
    );
  }

  /**
   * Resolve a DOI, arXiv ID, or title/query to academic metadata.
   * Gracefully returns { found: false, ... } without throwing 404 HTTP errors on misses.
   */
  @Post('resolve')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Resolve an academic DOI, arXiv, PMID, ISBN, or query',
  })
  @ApiEnvelopeResponse(ResolveAcademicQueryResponseDto, {
    status: HttpStatus.CREATED,
  })
  async resolve(
    @CurrentUser('id') userId: string,
    @Body('doi') doi?: string,
    @Body('query') query?: string,
  ) {
    const input = (query || doi || '').trim();
    const result = await this.citationService.resolveAcademicQuery(
      input,
      doi,
      userId,
    );
    return {
      found: result.found,
      data: result.work,
      queryType: result.queryType,
      provider: result.provider,
    };
  }

  /**
   * GET /citation/doi/:doi — for encoded DOIs (use encodeURIComponent on client).
   */
  @Get('doi/:doi')
  @RequirePermission(Permission.LIBRARY_READ)
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'Resolve bibliographic metadata by DOI' })
  @ApiEnvelopeResponse(ResolveAcademicQueryResponseDto)
  async getDoiReference(
    @CurrentUser('id') userId: string,
    @Param('doi') doi: string,
  ) {
    let cleanDoi: string;
    try {
      cleanDoi = decodeURIComponent(doi);
    } catch {
      throw new BadRequestException('Malformed DOI URI parameter');
    }
    const result = await this.citationService.resolveAcademicQuery(
      cleanDoi,
      cleanDoi,
      userId,
    );
    if (!result.found || !result.work) {
      throw new NotFoundException(`DOI not found on CrossRef (404)`);
    }
    return {
      found: true,
      data: result.work,
      provider: result.provider,
    };
  }

  @Get('crossref/search')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Search CrossRef works by bibliographic query' })
  @ApiEnvelopeResponse(SearchCrossRefResponseDto)
  async searchCrossRef(
    @Query('query') query: string,
    @Query('rows') rows?: string,
  ) {
    const parsedRows = rows ? parseInt(rows, 10) : 5;
    const numRows =
      Number.isFinite(parsedRows) && parsedRows > 0
        ? Math.min(parsedRows, 100)
        : 5;
    return this.citationService.searchCrossRef(query, numRows);
  }

  /**
   * Format citation for a persisted item by ID.
   * Route: GET /citation/items/:itemId/citation
   */
  @Get('items/:itemId/citation')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'Format citation for a stored library item' })
  @ApiEnvelopeResponse(FormattedCitationResponseDto)
  async getItemCitation(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Query('style') style?: string,
    @Query('index') index?: string,
    @Query('locator') locator?: string,
    @Query('label') label?: string,
    @Query('prefix') prefix?: string,
    @Query('suffix') suffix?: string,
    @Query('suppressAuthor') suppressAuthor?: string,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId') routeSpaceId?: string,
  ) {
    const parsedIndex = index ? parseInt(index, 10) : 1;
    const numIndex =
      Number.isFinite(parsedIndex) && parsedIndex > 0 ? parsedIndex : 1;
    const projectId =
      normalizeProjectSpaceId(querySpaceId) ||
      normalizeProjectSpaceId(routeSpaceId);
    const isSuppressAuthor =
      suppressAuthor === 'true' || suppressAuthor === '1';
    const hasContext = Boolean(
      locator || label || prefix || suffix || isSuppressAuthor,
    );
    const res = await this.citationService.formatItemById(
      userId,
      itemId,
      style,
      numIndex,
      projectId,
      hasContext
        ? {
            locator,
            label,
            prefix,
            suffix,
            suppressAuthor: isSuppressAuthor,
          }
        : undefined,
    );
    return {
      ...res,
      style: res.styleId,
      html: res.bibliographyHtml,
    };
  }

  /**
   * Batch format citations for multiple item IDs.
   * Route: POST /citation/batch-items
   */
  @Post('batch-items')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({
    summary: 'Format citations in batch for stored library item IDs',
  })
  @ApiEnvelopeResponse(FormatItemBatchResponseDto, {
    status: HttpStatus.CREATED,
  })
  async getBatchCitations(
    @CurrentUser('id') userId: string,
    @Body('itemIds') itemIds?: string[],
    @Body('style') style?: string,
    @Body('spaceId') bodySpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
    @Param('spaceId') routeSpaceId?: string,
  ) {
    const rawIds = Array.isArray(itemIds) ? itemIds : [];
    const uniqueIds = Array.from(new Set(rawIds));
    if (uniqueIds.length > 100) {
      throw new BadRequestException(
        'itemIds must contain at most 100 unique IDs per batch citation request',
      );
    }
    const projectId =
      normalizeProjectSpaceId(bodySpaceId) ||
      normalizeProjectSpaceId(querySpaceId) ||
      normalizeProjectSpaceId(routeSpaceId);
    return this.citationService.formatItemBatch(
      userId,
      uniqueIds,
      style,
      projectId,
    );
  }
}

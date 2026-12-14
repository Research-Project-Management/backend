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
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import { CitationService } from '@/modules/library/citation/services/citation.service';
import {
  FormatCitationDto,
  FormatBatchCitationDto,
} from '@/modules/library/citation/dto/citation.dto';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  ProjectAccessGuard,
  ProjectRoles,
  ProjectRole,
} from '@/modules/project/project/access';

@ApiTags('Library Citation')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/citation')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
export class CitationController {
  constructor(private readonly citationService: CitationService) {}

  @Get('styles')
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
  @Header('Cache-Control', 'private, max-age=3600')
  getStyles() {
    return this.citationService.getAvailableStyles();
  }

  /**
   * Search across the 10,000+ official CSL Style repository.
   */
  @Get('styles/search')
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
  @Header('Cache-Control', 'private, max-age=3600')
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
  @Header('Cache-Control', 'private, max-age=3600')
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
  @ProjectRoles(
    ProjectRole.OWNER,
    ProjectRole.COORDINATOR,
    ProjectRole.CONTRIBUTOR,
    ProjectRole.REVIEWER,
  )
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

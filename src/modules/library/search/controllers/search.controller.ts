import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  SearchService,
  SearchItemsQueryDto,
  SearchPageAnchorsQueryDto,
} from '@/modules/library/search/services/search.service';
import {
  SearchFacade,
  SEARCH_FACADE,
  type ISearchFacade,
  type SearchOptions,
  type FacetResult,
} from '@/modules/library/search/services/search.facade';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  SearchItemsResponseDto,
  PageAnchorMatchResponseDto,
} from '@/modules/library/search/dto/search-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

export {
  SearchFacade,
  SEARCH_FACADE,
  SearchItemsQueryDto,
  SearchPageAnchorsQueryDto,
};
export type { ISearchFacade, SearchOptions, FacetResult };

@ApiTags('Library Search')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/search')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Search library items with filters and facets' })
  @ApiEnvelopeResponse(SearchItemsResponseDto)
  async searchItems(
    @CurrentUser('id') userId: string,
    @Query() dto: SearchItemsQueryDto,
    @Param('spaceId') routeProjectId?: string,
  ) {
    if (routeProjectId) {
      dto.spaceId = routeProjectId;
    }
    return this.searchService.search(userId, dto);
  }

  @Get('attachments/:attachmentId/anchors')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Search PDF attachment pages for text occurrences and offsets',
  })
  @ApiEnvelopeResponse(PageAnchorMatchResponseDto, { isArray: true })
  async searchAnchors(
    @CurrentUser('id') userId: string,
    @Param('attachmentId') attachmentId: string,
    @Query() queryOrTerm?: SearchPageAnchorsQueryDto | string,
    @Query('pageIndex') rawPageIndex?: string | number,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const isDtoObject =
      queryOrTerm !== null &&
      typeof queryOrTerm === 'object' &&
      !Array.isArray(queryOrTerm);
    const term = isDtoObject
      ? (queryOrTerm.term ?? '')
      : typeof queryOrTerm === 'string'
        ? queryOrTerm
        : '';
    const candidatePage = isDtoObject ? queryOrTerm.pageIndex : rawPageIndex;
    const parsedPage =
      typeof candidatePage === 'number'
        ? Number.isInteger(candidatePage) && candidatePage >= 0
          ? candidatePage
          : undefined
        : candidatePage !== undefined
          ? (() => {
              const p = parseInt(candidatePage, 10);
              return Number.isInteger(p) && p >= 0 ? p : undefined;
            })()
          : undefined;
    const effectiveProjectId =
      routeProjectId ||
      (isDtoObject ? queryOrTerm.spaceId : undefined) ||
      queryProjectId;

    return this.searchService.searchPageAnchors(
      userId,
      attachmentId,
      term,
      parsedPage,
      effectiveProjectId,
    );
  }
}

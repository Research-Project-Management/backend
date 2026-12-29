/**
 * modules/pages/docstore/controllers/search-replace.controller.ts
 * Domain-focused controller handling project-wide full-text/regex search
 * and batch document replacement routes.
 */

import {
  Controller,
  Post,
  Param,
  Query,
  Body,
  Req,
  HttpStatus,
  HttpCode,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import {
  ApiEnvelopeResponse,
  AuthenticatedRequest,
  UserRateLimit,
  UserRateLimitGuard,
} from '@/core';
import { resolvePageControllerCoordinates } from '@/modules/pages/core';
import { ReplaceDocumentsDto, SearchDocumentsDto } from '../dto/doc.dto';
import {
  ReplaceDocumentsResponseDto,
  SearchDocumentsResponseDto,
} from '../dto/search-replace-response.dto';
import { SearchReplaceService } from '../services/search-replace.service';

@ApiTags('Pages - Search & Presence')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_READ)
export class SearchReplaceController {
  constructor(private readonly searchReplaceService: SearchReplaceService) {}

  @Post('spaces/:spaceId/pages/search')
  @UseGuards(UserRateLimitGuard)
  @UserRateLimit('search-replace')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Search across LaTeX/text documents in a space' })
  @ApiEnvelopeResponse(SearchDocumentsResponseDto)
  async searchDocuments(
    @Param('spaceId') routeSpaceId: string,
    @Body() body: SearchDocumentsDto,
    @Req() req?: AuthenticatedRequest,
    @ResolvedSpace() space?: string | { id: string } | null,
    @Query('pageId') queryPageId?: string,
  ) {
    const { spaceId: targetSpaceId, pageId: resolvedPageId } =
      resolvePageControllerCoordinates(
        { spaceId: routeSpaceId || body?.spaceId },
        space,
        queryPageId || body?.pageId,
        req,
      );
    if (!targetSpaceId) {
      throw new BadRequestException('Space context required');
    }
    return this.searchReplaceService.searchDocuments(targetSpaceId, {
      ...body,
      ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
    });
  }

  @Post('spaces/:spaceId/pages/replace')
  @UseGuards(UserRateLimitGuard)
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @UserRateLimit('search-replace')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replace text/regex across documents in a space' })
  @ApiEnvelopeResponse(ReplaceDocumentsResponseDto)
  async replaceDocuments(
    @Param('spaceId') routeSpaceId: string,
    @Body() body: ReplaceDocumentsDto,
    @Req() req?: AuthenticatedRequest,
    @ResolvedSpace() space?: string | { id: string } | null,
    @Query('pageId') queryPageId?: string,
  ) {
    const { spaceId: targetSpaceId, pageId: resolvedPageId } =
      resolvePageControllerCoordinates(
        { spaceId: routeSpaceId || body?.spaceId },
        space,
        queryPageId || body?.pageId,
        req,
      );
    if (!targetSpaceId) {
      throw new BadRequestException('Space context required');
    }
    return this.searchReplaceService.replaceDocuments(targetSpaceId, {
      ...body,
      ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
    });
  }
}

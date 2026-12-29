/**
 * modules/pages/page/doc.controller.ts
 * Thin Domain Controller handling PageDoc CRUD and OCC writes.
 * Delegates aggregate lifecycle and business logic to PageService.
 */

import { Controller, Get, Put, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { PageService, type PageDocRanges } from './services/page.service';
import { UpdatePageContentDto } from './dto/page.dto';
import {
  PageDocumentResponseDto,
  UpdatePageContentResponseDto,
} from './dto/page-response.dto';

export type { PageDocRanges };

@ApiTags('Pages - Documents')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_READ)
export class DocController {
  constructor(private readonly pageService: PageService) {}

  /**
   * GET /api/v1/pages/docs/:pageId
   */
  @Get('spaces/:spaceId/pages/docs/:pageId')
  @ApiOperation({ summary: 'Get document by pageId from database' })
  @ApiEnvelopeResponse(PageDocumentResponseDto)
  async getPageById(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.getPageById(pageId, authorizedProjectId);
  }

  /**
   * PUT /api/v1/pages/docs/:pageId
   */
  @Put('spaces/:spaceId/pages/docs/:pageId')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @ApiOperation({ summary: 'Update document content by pageId' })
  @ApiEnvelopeResponse(UpdatePageContentResponseDto)
  async updatePageContent(
    @Param('pageId') pageId: string,
    @Body() body: UpdatePageContentDto,
    @ResolvedSpace() authorizedSpaceId?: string | { id: string } | null,
  ) {
    return this.pageService.updatePageContent(pageId, body, authorizedSpaceId);
  }
}

/**
 * modules/pages/page/doc.controller.ts
 * Thin Domain Controller handling PageDoc CRUD and OCC writes.
 * Delegates aggregate lifecycle and business logic to PageService.
 */

import { Controller, Get, Put, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  RequireRole,
  Role,
  ResolvedSpace,
} from '@/modules/project/project/access';
import {
  PageService,
  type UpdatePageContentParams,
  type PageDocRanges,
} from './services/page.service';

export type { PageDocRanges };

@ApiTags('Pages - Documents')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/pages')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
@RequireRole(Role.REVIEWER)
export class DocController {
  constructor(private readonly pageService: PageService) {}

  /**
   * GET /api/v1/pages/pages/:pageId
   * GET /api/v1/pages/docs/:pageId
   */
  @Get(['pages/:pageId', 'docs/:pageId'])
  @ApiOperation({ summary: 'Get document by pageId from database' })
  async getPageById(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.getPageById(pageId, authorizedProjectId);
  }

  /**
   * PUT /api/v1/pages/pages/:pageId
   * PUT /api/v1/pages/docs/:pageId
   * PUT /api/v1/pages/spaces/:projectId/docs/:pageId
   * PUT /api/v1/pages/spaces/:projectId/docs/doc/:pageId
   */
  @Put([
    'pages/:pageId',
    'docs/:pageId',
    'spaces/:spaceId/docs/:pageId',
    'spaces/:spaceId/docs/doc/:pageId',
  ])
  @RequireRole(Role.CONTRIBUTOR)
  @ApiOperation({ summary: 'Update document content by pageId' })
  async updatePageContent(
    @Param('pageId') pageId: string,
    @Body() body: UpdatePageContentParams,
    @Param('spaceId') routeSpaceId?: string,
    @ResolvedSpace() authorizedSpaceId?: string | { id: string } | null,
  ) {
    return this.pageService.updatePageContent(
      pageId,
      body,
      authorizedSpaceId || routeSpaceId,
    );
  }
}

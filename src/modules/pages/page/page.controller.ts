/**
 * modules/pages/page/page.controller.ts
 * Canonical REST controller for Page aggregate lifecycle:
 * project page CRUD, thumbnails, child files, cross-project import, trash/restore, duplicate, and labels.
 */

import {
  Controller,
  Get,
  Put,
  Patch,
  Post,
  Delete,
  Param,
  Body,
  Query,
  Req,
  HttpStatus,
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ApiEnvelopeResponse, AuthenticatedRequest, isUuid } from '@/core';
import { PageService } from './services/page.service';
import {
  AssignPageLabelsDto,
  CreatePageFileDto,
  CreateProjectPageDto,
  ImportFileFromProjectDto,
  SetPageFavoriteDto,
  SetPagePinDto,
  UpdatePageMetadataDto,
  UpdatePageThumbnailDto,
} from './dto/page.dto';
import {
  CreatePageFileResponseDto,
  CreatePageResponseDto,
  DeletedPageFileListResponseDto,
  PageFavoriteIdsResponseDto,
  PageFavoriteResponseDto,
  PagePinIdsResponseDto,
  PagePinResponseDto,
  PageFileListResponseDto,
  PageLabelsResponseDto,
  PageListResponseDto,
  PageSuccessResponseDto,
  PurgePageResponseDto,
  RestorePageResponseDto,
  TrashPageListResponseDto,
  UpdatePageMetadataResponseDto,
  UpdatePageThumbnailResponseDto,
} from './dto/page-response.dto';

@ApiTags('Pages')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/pages')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_READ)
export class PageController {
  constructor(private readonly pageService: PageService) {}

  // ── Project Pages ───────────────────────────────────────────────────────────

  @Get('spaces/:spaceId/docs')
  @ApiOperation({ summary: 'List pages in a project space' })
  @ApiEnvelopeResponse(PageListResponseDto)
  async getProjectPages(
    @Param('spaceId') spaceId: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    return this.pageService.getProjectPages(effectiveSpaceId, {
      status,
      search,
    });
  }

  @Post('spaces/:spaceId/docs')
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new page in a project space' })
  @ApiEnvelopeResponse(CreatePageResponseDto, { status: HttpStatus.CREATED })
  async createProjectPage(
    @Param('spaceId') spaceId: string,
    @Body() body: CreateProjectPageDto,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    const userId = req?.user?.id || req?.user?.sub || null;
    return this.pageService.createProjectPage(effectiveSpaceId, body, userId);
  }

  @Get('spaces/:spaceId/favorites')
  @ApiOperation({ summary: 'List current user favorite page IDs in a space' })
  @ApiEnvelopeResponse(PageFavoriteIdsResponseDto)
  async getFavoritePageIds(
    @Param('spaceId') spaceId: string,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    const userId = req?.user?.id || req?.user?.sub || '';
    const pageIds = await this.pageService.getFavoritePageIds(
      effectiveSpaceId,
      userId,
    );
    return { pageIds };
  }

  @Put('spaces/:spaceId/docs/:pageId/favorite')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle personal favorite status for a page' })
  @ApiEnvelopeResponse(PageFavoriteResponseDto)
  async setPageFavorite(
    @Param('spaceId') spaceId: string,
    @Param('pageId') pageId: string,
    @Body() body: SetPageFavoriteDto,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    const userId = req?.user?.id || req?.user?.sub || '';
    return this.pageService.setPageFavorite(
      effectiveSpaceId,
      pageId,
      userId,
      Boolean(body?.isFavorite),
    );
  }

  @Get('spaces/:spaceId/pins')
  @ApiOperation({ summary: 'List current user pinned page IDs in a space' })
  @ApiEnvelopeResponse(PagePinIdsResponseDto)
  async getPinnedPageIds(
    @Param('spaceId') spaceId: string,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    const userId = req?.user?.id || req?.user?.sub || '';
    const pageIds = await this.pageService.getPinnedPageIds(
      effectiveSpaceId,
      userId,
    );
    return { pageIds };
  }

  @Put('spaces/:spaceId/docs/:pageId/pin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle sidebar pin status for a page' })
  @ApiEnvelopeResponse(PagePinResponseDto)
  async setPagePin(
    @Param('spaceId') spaceId: string,
    @Param('pageId') pageId: string,
    @Body() body: SetPagePinDto,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    const userId = req?.user?.id || req?.user?.sub || '';
    return this.pageService.setPagePin(
      effectiveSpaceId,
      pageId,
      userId,
      Boolean(body?.isPinned),
    );
  }

  // ── Page Metadata & Thumbnail ───────────────────────────────────────────────

  @Patch('docs/:pageId/metadata')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update page title, description, or status' })
  @ApiEnvelopeResponse(UpdatePageMetadataResponseDto)
  async updateMetadata(
    @Param('pageId') pageId: string,
    @Body() body: UpdatePageMetadataDto,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.updatePageMetadata(
      pageId,
      body,
      authorizedProjectId,
    );
  }

  @Put('docs/:pageId/thumbnail')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update rendered PDF thumbnail for a page' })
  @ApiEnvelopeResponse(UpdatePageThumbnailResponseDto)
  async updateThumbnail(
    @Param('pageId') pageId: string,
    @Body() body: UpdatePageThumbnailDto,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.updateThumbnail(
      pageId,
      body?.pdfThumbnail || '',
      authorizedProjectId,
    );
  }

  // ── Page Files & Cross-Project Import ───────────────────────────────────────

  @Get('docs/:pageId/files')
  @ApiOperation({ summary: 'List files belonging to a page' })
  @ApiEnvelopeResponse(PageFileListResponseDto)
  async getPageFiles(
    @Param('pageId') pageId: string,
    @Query('includeContent') includeContent?: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    const shouldInclude = includeContent === 'true' || includeContent === '1';
    return this.pageService.getPageFiles(pageId, authorizedProjectId, {
      includeContent: shouldInclude,
    });
  }

  @Post('docs/:pageId/files')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a child text file inside a page' })
  @ApiEnvelopeResponse(CreatePageFileResponseDto, {
    status: HttpStatus.CREATED,
  })
  async createPageFile(
    @Param('pageId') pageId: string,
    @Body() body: CreatePageFileDto,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.createPageFile(pageId, body, authorizedProjectId);
  }

  @Post('spaces/:spaceId/files/import-from-project')
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Import a document or binary file from another project',
  })
  @ApiEnvelopeResponse(CreatePageFileResponseDto, {
    status: HttpStatus.CREATED,
  })
  async importFileFromProject(
    @Param('spaceId') spaceId: string,
    @Body() body: ImportFileFromProjectDto,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedSpaceId?: string | { id: string } | null,
  ) {
    const userId = req?.user?.id || req?.user?.sub || null;
    return this.pageService.importFileFromProject(
      spaceId,
      body,
      authorizedSpaceId,
      userId,
    );
  }

  // ── Trash, Restore, Purge & Duplicate ───────────────────────────────────────

  @Get('spaces/:spaceId/trash')
  @ApiOperation({ summary: 'List soft-deleted pages in a project space trash' })
  @ApiEnvelopeResponse(TrashPageListResponseDto)
  async getTrashPages(
    @Param('spaceId') spaceId: string,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    return this.pageService.getTrashPages(effectiveSpaceId);
  }

  @Delete('docs/:pageId')
  @RequirePermission(Permission.DOCUMENT_DELETE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete a page or child file (move to trash)' })
  @ApiEnvelopeResponse(PageSuccessResponseDto)
  async deletePage(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.deletePage(pageId, authorizedProjectId);
  }

  @Delete('docs/:pageId/permanent')
  @RequirePermission(Permission.DOCUMENT_DELETE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Permanently delete a page and reclaim CAS blobs & storage quota',
  })
  @ApiEnvelopeResponse(PurgePageResponseDto)
  async purgePagePermanently(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.purgePagePermanently(pageId, authorizedProjectId);
  }

  @Get('docs/:pageId/deleted-files')
  @ApiOperation({ summary: 'List soft-deleted files in a page/project' })
  @ApiEnvelopeResponse(DeletedPageFileListResponseDto)
  async getDeletedFiles(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.getDeletedFiles(pageId, authorizedProjectId);
  }

  @Post('docs/:pageId/restore')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore a soft-deleted page or file' })
  @ApiEnvelopeResponse(RestorePageResponseDto)
  async restorePage(
    @Param('pageId') pageId: string,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    return this.pageService.restorePage(pageId, authorizedProjectId);
  }

  @Post('docs/:pageId/duplicate')
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Duplicate a page with its content and tree node' })
  @ApiEnvelopeResponse(CreatePageResponseDto, { status: HttpStatus.CREATED })
  async duplicatePage(
    @Param('pageId') pageId: string,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authorizedProjectId?: string | { id: string } | null,
  ) {
    const userId = req?.user?.id || req?.user?.sub || null;
    return this.pageService.duplicatePage(pageId, authorizedProjectId, userId);
  }

  // ── Page Labels ─────────────────────────────────────────────────────────────

  @Put('spaces/:spaceId/docs/:pageId/labels')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @ApiOperation({ summary: 'Replace labels assigned to a page' })
  @ApiEnvelopeResponse(PageLabelsResponseDto)
  async replacePageLabels(
    @Param('spaceId') spaceId: string,
    @Param('pageId') pageId: string,
    @Body() body: AssignPageLabelsDto,
    @ResolvedSpace() authorizedSpaceId?: string | null,
  ) {
    const effectiveSpaceId =
      authorizedSpaceId && isUuid(authorizedSpaceId)
        ? authorizedSpaceId
        : spaceId;
    return this.pageService.assignPageLabels(
      effectiveSpaceId,
      pageId,
      body?.labelIds,
    );
  }
}

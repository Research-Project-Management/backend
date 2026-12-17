import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Put,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { TagsService } from '@/modules/library/catalog/services/tags.service';
import {
  CreateTagDto,
  UpdateTagDto,
  SplitTagDto,
} from '@/modules/library/catalog/dto/tags.dto';
import {
  DeleteAutomaticTagsResponseDto,
  LibraryTagSuccessResponseDto,
  SplitTagResponseDto,
  TagItemResponseDto,
  TagListResponseDto,
} from '@/modules/library/catalog/dto/notes-tags-collections-response.dto';

@ApiTags('Library Tags')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/tags')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class TagController {
  constructor(private readonly tagsService: TagsService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List tags in personal or project scope' })
  @ApiEnvelopeResponse(TagListResponseDto)
  async getTags(
    @CurrentUser('id') userId: string,
    @Query('includeInactive') includeInactive?: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const tags = await this.tagsService.getTags(userId, {
      includeInactive: includeInactive === 'true',
      projectId,
    });
    return { tags, total: tags.length };
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create or get a tag' })
  @ApiEnvelopeResponse(TagItemResponseDto, { status: HttpStatus.CREATED })
  async createTag(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateTagDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    const tag = await this.tagsService.createOrGetTag(
      userId,
      dto.name,
      dto.color,
      dto.type,
      projectId,
      dto.shortcut,
    );
    return { tag };
  }

  @Put(':tagId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update a tag' })
  @ApiEnvelopeResponse(TagItemResponseDto)
  async updateTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Body() dto: UpdateTagDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const tag = await this.tagsService.updateTag(
      userId,
      tagId,
      {
        name: dto.name,
        color: dto.color,
        type: dto.type,
        shortcut: dto.shortcut,
        expectedVersion: dto.expectedVersion,
      },
      projectId,
    );
    return { tag };
  }

  @Patch(':tagId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Patch a tag' })
  @ApiEnvelopeResponse(TagItemResponseDto)
  async patchTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Body() dto: UpdateTagDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    return this.updateTag(userId, tagId, dto, queryProjectId, paramProjectId);
  }

  @Post(':tagId/split')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Atomically split a tag into multiple tags while preserving all item associations',
  })
  @ApiEnvelopeResponse(SplitTagResponseDto)
  async splitTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Body() dto: SplitTagDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    const res = await this.tagsService.splitTag(
      userId,
      tagId,
      dto?.parts || [],
      projectId,
    );
    return { success: true, ...res };
  }

  @Delete('automatic')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete all automatic tags' })
  @ApiEnvelopeResponse(DeleteAutomaticTagsResponseDto)
  async deleteAutomaticTags(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const res = await this.tagsService.deleteAutomaticTags(userId, projectId);
    return { success: true, ...res };
  }

  @Delete(':tagId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete a tag' })
  @ApiEnvelopeResponse(LibraryTagSuccessResponseDto)
  async deleteTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    await this.tagsService.deleteTag(userId, tagId, projectId);
    return { success: true };
  }

  @Post(':tagId/items/:itemId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign tag to item' })
  @ApiEnvelopeResponse(LibraryTagSuccessResponseDto)
  async assignTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    await this.tagsService.assignTag(userId, tagId, itemId, projectId);
    return { success: true };
  }

  @Delete(':tagId/items/:itemId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Remove tag from item' })
  @ApiEnvelopeResponse(LibraryTagSuccessResponseDto)
  async removeTag(
    @CurrentUser('id') userId: string,
    @Param('tagId') tagId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    await this.tagsService.removeTag(userId, tagId, itemId, projectId);
    return { success: true };
  }
}

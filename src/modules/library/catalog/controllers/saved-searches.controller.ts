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
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { SavedSearchesService } from '@/modules/library/catalog/services/saved-searches.service';
import {
  CreateSavedSearchDto,
  UpdateSavedSearchDto,
  PreviewSavedSearchDto,
  ExecuteSavedSearchQueryDto,
} from '@/modules/library/catalog/dto/saved-searches.dto';

@ApiTags('Library Saved Searches (Smart Collections)')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/saved-searches')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class SavedSearchesController {
  constructor(protected readonly savedSearchesService: SavedSearchesService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List all saved searches' })
  async findAll(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.savedSearchesService.findAll(userId, projectId);
  }

  @Post('preview')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Preview saved search condition results' })
  async preview(
    @CurrentUser('id') userId: string,
    @Body() dto: PreviewSavedSearchDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    return this.savedSearchesService.preview(userId, dto, projectId);
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Create a saved search' })
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateSavedSearchDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    return this.savedSearchesService.create(userId, dto, projectId);
  }

  @Get(':id')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get saved search by ID' })
  async findById(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.savedSearchesService.findById(userId, id, projectId);
  }

  @Put(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update a saved search' })
  async update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSavedSearchDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.savedSearchesService.update(userId, id, dto, projectId);
  }

  @Patch(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Patch a saved search' })
  async updatePatch(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSavedSearchDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    return this.update(userId, id, dto, queryProjectId, paramProjectId);
  }

  @Delete(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete a saved search' })
  async delete(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.savedSearchesService.delete(userId, id, projectId);
  }

  @Get(':id/execute')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Execute saved search and return matching items' })
  async execute(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query() query?: ExecuteSavedSearchQueryDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const dto = query ?? new ExecuteSavedSearchQueryDto();
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto.spaceId,
    );
    return this.savedSearchesService.execute(userId, id, dto, projectId);
  }
}

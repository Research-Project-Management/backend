import {
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Param,
  Query,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  ProjectRoles,
  RequirePermission,
} from '@/modules/identity/authz';
import { ArchiveService } from './archive.service';
import {
  BulkArchiveProjectItemsDto,
  BulkArchiveWorkItemsDto,
  BulkDeleteProjectArchivesDto,
  BulkRestoreProjectArchivesDto,
  ProjectScopedArchivesResponseDto,
  QueryProjectArchivesDto,
} from './dto/archive.dto';
import {
  ArchiveItemsOutcomeDto,
  ArchiveProjectMutationResponseDto,
  ArchiveWorkItemsOutcomeDto,
  ArchivedProjectsListResponseDto,
  DeleteArchivesOutcomeDto,
  RestoreArchivesOutcomeDto,
} from './dto/archive-response.dto';

@ApiTags('Project Archiving')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('api/v1/projects')
export class ArchiveController {
  constructor(private readonly archiveService: ArchiveService) {}

  @Get('archived')
  @ApiOperation({ summary: 'List all archived projects for current user' })
  @ApiEnvelopeResponse(ArchivedProjectsListResponseDto, {
    description: 'List of archived projects',
  })
  getArchivedProjects(@CurrentUser('id') userId: string) {
    return this.archiveService.findArchived(userId);
  }

  @Patch(':projectId/archive')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Archive a project (freezes data and hides from active lists)',
  })
  @ApiEnvelopeResponse(ArchiveProjectMutationResponseDto, {
    description: 'Project archived successfully',
  })
  archiveProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.archive(projectId, userId);
  }

  @Patch(':projectId/unarchive')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({ summary: 'Unarchive/restore a project to active status' })
  @ApiEnvelopeResponse(ArchiveProjectMutationResponseDto, {
    description: 'Project restored from archive successfully',
  })
  unarchiveProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.unarchive(projectId, userId);
  }

  @Get(':projectId/archives')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary: 'Get project-scoped archived work items for a single project',
  })
  @ApiEnvelopeResponse(ProjectScopedArchivesResponseDto, {
    description: 'Project-scoped archived items and cursor pagination metadata',
  })
  getProjectArchives(
    @Param('projectId') projectId: string,
    @Query() query: QueryProjectArchivesDto,
  ) {
    return this.archiveService.getProjectArchives(projectId, query);
  }

  @Post(':projectId/archives')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Archive work items within a single project',
  })
  @ApiEnvelopeResponse(ArchiveItemsOutcomeDto, {
    description: 'Archived work items count',
  })
  archiveProjectItems(
    @Param('projectId') projectId: string,
    @Body() dto: BulkArchiveProjectItemsDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.archiveProjectItems(projectId, dto, userId);
  }

  @Post(':projectId/archives/work-items')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Archive one or more work items within a single project',
  })
  @ApiEnvelopeResponse(ArchiveWorkItemsOutcomeDto, {
    description: 'Archived work items count',
  })
  archiveProjectWorkItems(
    @Param('projectId') projectId: string,
    @Body() dto: BulkArchiveWorkItemsDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.archiveProjectWorkItems(projectId, dto, userId);
  }

  @Post(':projectId/archives/restore')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived work items within a single project',
  })
  @ApiEnvelopeResponse(RestoreArchivesOutcomeDto, {
    description: 'Restored work items count',
  })
  restoreProjectArchives(
    @Param('projectId') projectId: string,
    @Body() dto: BulkRestoreProjectArchivesDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.restoreProjectItems(projectId, dto, userId);
  }

  @Delete(':projectId/archives')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Move archived work items to Work Item Trash',
  })
  @ApiEnvelopeResponse(DeleteArchivesOutcomeDto, {
    description: 'Moved archived work items to Work Item Trash',
  })
  deleteProjectArchives(
    @Param('projectId') projectId: string,
    @Body() dto: BulkDeleteProjectArchivesDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.deleteProjectArchives(projectId, dto, userId);
  }
}

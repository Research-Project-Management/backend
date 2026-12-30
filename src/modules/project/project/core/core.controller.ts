import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CoreService } from './core.service';
import { CreateProjectDto } from './dto/create.dto';
import {
  AssignProjectLabelsDto,
  SetProjectLeadDto,
  ToggleFavoriteDto,
  UpdateProjectDto,
} from './dto/update.dto';
import { ProjectQueryDto } from './dto/query.dto';
import {
  CheckIdentifierResponseDto,
  ProjectDetailResponseDto,
  ProjectFavoriteToggleResponseDto,
  ProjectLabelSummaryDto,
  ProjectLeadUpdatedResponseDto,
  ProjectListResponseDto,
  ProjectMutationMessageResponseDto,
  ProjectResponseDto,
  ProjectRestoreResponseDto,
} from './dto/response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  ProjectRoles,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';

/**
 * Core Controller for Project Aggregate Root.
 * Coordinates basic CRUD and lifecycle management.
 * Specialized sub-domains (State, Label, Template, Archive, Analytics, Favorite)
 * are handled by their respective dedicated sub-modules.
 */
@ApiTags('Projects')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
@RequireProjectSpace()
export class CoreController {
  constructor(private readonly projectService: CoreService) {}

  @Get('projects')
  @ApiOperation({
    summary:
      'List user projects (My Projects & Shared with Me) with multi-dimensional filtering',
  })
  @ApiEnvelopeResponse(ProjectListResponseDto, {
    description: 'List of projects accessible by the current user',
  })
  async getUserProjects(
    @CurrentUser('id') userId: string,
    @Query() query: ProjectQueryDto,
  ) {
    return this.projectService.findUserProjects(userId, query);
  }

  @Post('projects')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new project for current user' })
  @ApiEnvelopeResponse(ProjectDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Project created successfully',
  })
  async createProject(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectDto,
  ) {
    return this.projectService.create(userId, dto);
  }

  @Get('projects/check-identifier')
  @ApiOperation({
    summary:
      'Check if a project identifier is available and get a suggested alternative if taken',
  })
  @ApiEnvelopeResponse(CheckIdentifierResponseDto, {
    description:
      'Identifier availability check and suggested available identifier',
  })
  async checkIdentifier(
    @CurrentUser('id') userId: string,
    @Query('identifier') identifier?: string,
    @Query('name') name?: string,
  ) {
    return this.projectService.checkIdentifierAvailability(
      userId,
      identifier,
      name,
    );
  }

  @Get('projects/trash')
  @ApiOperation({
    summary: 'List all soft-deleted projects in trash for current user',
  })
  @ApiEnvelopeResponse(ProjectResponseDto, {
    isArray: true,
    description: 'List of trashed projects',
  })
  async getTrashedProjects(@CurrentUser('id') userId: string) {
    return this.projectService.findTrashedProjects(userId);
  }

  @Get('spaces/:spaceId/project')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project detail by ID' })
  @ApiEnvelopeResponse(ProjectDetailResponseDto, {
    description: 'Project details',
  })
  async getProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.findById(projectId, userId);
  }

  @Put('spaces/:spaceId/project')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Update project settings (Owner only)' })
  @ApiEnvelopeResponse(ProjectDetailResponseDto, {
    description: 'Project updated successfully',
  })
  async updateProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: UpdateProjectDto,
  ) {
    return this.projectService.update(projectId, dto, actorId);
  }

  @Patch('spaces/:spaceId/project/lead')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({ summary: 'Assign the research lead from project members' })
  @ApiEnvelopeResponse(ProjectLeadUpdatedResponseDto, {
    description: 'Project lead updated successfully',
  })
  async setProjectLead(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: SetProjectLeadDto,
  ) {
    return this.projectService.setLead(projectId, dto.leadUserId, actorId);
  }

  @Delete('spaces/:spaceId/project')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_DELETE)
  @ApiOperation({ summary: 'Soft-delete a project (moves to trash)' })
  @ApiEnvelopeResponse(ProjectMutationMessageResponseDto, {
    description: 'Project moved to trash successfully',
  })
  async deleteProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.projectService.softDeleteProject(projectId, actorId);
  }

  @Post('spaces/:spaceId/project/restore')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Restore a soft-deleted project from trash' })
  @ApiEnvelopeResponse(ProjectRestoreResponseDto, {
    description: 'Project restored successfully',
  })
  async restoreProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.restoreProject(projectId, userId);
  }

  @Post('spaces/:spaceId/project/favorite/toggle')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Toggle favorite status for current user' })
  @ApiEnvelopeResponse(ProjectFavoriteToggleResponseDto, {
    description: 'Project favorite status updated',
  })
  async toggleFavorite(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto?: ToggleFavoriteDto,
  ) {
    return this.projectService.toggleFavorite(
      projectId,
      userId,
      dto?.isFavorite,
    );
  }

  @Get('spaces/:spaceId/project-labels')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project-level labels assigned to a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Assigned project labels',
  })
  async getProjectLabels(@ResolvedSpace() projectId: string) {
    return this.projectService.getProjectLabels(projectId);
  }

  @Post('spaces/:spaceId/project-labels')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Assign project-level labels to a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Updated assigned project labels',
  })
  async assignProjectLabels(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: AssignProjectLabelsDto,
  ) {
    return this.projectService.assignProjectLabels(
      projectId,
      userId,
      dto.labelIds,
    );
  }

  @Delete('spaces/:spaceId/project-labels/:labelId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Remove a project-level label from a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Remaining assigned project labels',
  })
  async removeProjectLabel(
    @ResolvedSpace() projectId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.removeProjectLabel(projectId, userId, labelId);
  }

  @Delete('spaces/:spaceId/project/permanent')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_DELETE)
  @ApiOperation({
    summary: 'Permanently delete a project (irreversible)',
  })
  @ApiEnvelopeResponse(ProjectMutationMessageResponseDto, {
    description: 'Project permanently deleted',
  })
  async permanentDeleteProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.permanentDeleteProject(projectId, userId);
  }
}

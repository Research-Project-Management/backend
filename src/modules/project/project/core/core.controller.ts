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
} from '@/modules/identity/authz';

/**
 * Core Controller for Project Aggregate Root.
 * Coordinates basic CRUD and lifecycle management.
 * Specialized sub-domains (State, Label, Template, Archive, Analytics, Favorite)
 * are handled by their respective dedicated sub-modules.
 */
@ApiTags('Projects')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/projects')
@UseGuards(JwtAuthGuard)
export class CoreController {
  constructor(private readonly projectService: CoreService) {}

  @Get()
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

  @Post()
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

  @Get('check-identifier')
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

  @Get('trash')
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

  @Get(':projectId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project detail by ID' })
  @ApiEnvelopeResponse(ProjectDetailResponseDto, {
    description: 'Project details',
  })
  async getProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.findById(projectId, userId);
  }

  @Put(':projectId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Update project settings (Owner only)' })
  @ApiEnvelopeResponse(ProjectDetailResponseDto, {
    description: 'Project updated successfully',
  })
  async updateProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: UpdateProjectDto,
  ) {
    return this.projectService.update(projectId, dto, actorId);
  }

  @Patch(':projectId/lead')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({ summary: 'Assign the research lead from project members' })
  @ApiEnvelopeResponse(ProjectLeadUpdatedResponseDto, {
    description: 'Project lead updated successfully',
  })
  async setProjectLead(
    @Param('projectId') projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: SetProjectLeadDto,
  ) {
    return this.projectService.setLead(projectId, dto.leadUserId, actorId);
  }

  @Delete(':projectId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_DELETE)
  @ApiOperation({ summary: 'Soft-delete a project (moves to trash)' })
  @ApiEnvelopeResponse(ProjectMutationMessageResponseDto, {
    description: 'Project moved to trash successfully',
  })
  async deleteProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.projectService.softDeleteProject(projectId, actorId);
  }

  @Post(':projectId/restore')
  @ApiOperation({ summary: 'Restore a soft-deleted project from trash' })
  @ApiEnvelopeResponse(ProjectRestoreResponseDto, {
    description: 'Project restored successfully',
  })
  async restoreProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.restoreProject(projectId, userId);
  }

  @Post(':projectId/favorite/toggle')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Toggle favorite status for current user' })
  @ApiEnvelopeResponse(ProjectFavoriteToggleResponseDto, {
    description: 'Project favorite status updated',
  })
  async toggleFavorite(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto?: ToggleFavoriteDto,
  ) {
    return this.projectService.toggleFavorite(
      projectId,
      userId,
      dto?.isFavorite,
    );
  }

  @Get(':projectId/project-labels')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project-level labels assigned to a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Assigned project labels',
  })
  async getProjectLabels(@Param('projectId') projectId: string) {
    return this.projectService.getProjectLabels(projectId);
  }

  @Post(':projectId/project-labels')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Assign project-level labels to a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Updated assigned project labels',
  })
  async assignProjectLabels(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: AssignProjectLabelsDto,
  ) {
    return this.projectService.assignProjectLabels(
      projectId,
      userId,
      dto.labelIds,
    );
  }

  @Delete(':projectId/project-labels/:labelId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Remove a project-level label from a project' })
  @ApiEnvelopeResponse(ProjectLabelSummaryDto, {
    isArray: true,
    description: 'Remaining assigned project labels',
  })
  async removeProjectLabel(
    @Param('projectId') projectId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.removeProjectLabel(projectId, userId, labelId);
  }

  @Delete(':projectId/permanent')
  @ApiOperation({
    summary: 'Permanently delete a project (irreversible)',
  })
  @ApiEnvelopeResponse(ProjectMutationMessageResponseDto, {
    description: 'Project permanently deleted',
  })
  async permanentDeleteProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.permanentDeleteProject(projectId, userId);
  }
}

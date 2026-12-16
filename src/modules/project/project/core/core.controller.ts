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
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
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
  ProjectDetailResponseDto,
  ProjectListResponseDto,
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
  @ApiResponse({
    status: 200,
    description: 'List of projects accessible by the current user',
    type: ProjectListResponseDto,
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
  @ApiResponse({
    status: 201,
    description: 'Project created successfully',
    type: ProjectDetailResponseDto,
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
  @ApiResponse({
    status: 200,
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
  @ApiResponse({
    status: 200,
    description: 'List of trashed projects',
    type: [ProjectListResponseDto],
  })
  async getTrashedProjects(@CurrentUser('id') userId: string) {
    return this.projectService.findTrashedProjects(userId);
  }

  @Get(':projectId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project detail by ID' })
  @ApiResponse({
    status: 200,
    description: 'Project details',
    type: ProjectDetailResponseDto,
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
  @ApiResponse({
    status: 200,
    description: 'Project updated successfully',
    type: ProjectDetailResponseDto,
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
  @ApiResponse({
    status: 200,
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
  @ApiResponse({
    status: 200,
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
  async getProjectLabels(@Param('projectId') projectId: string) {
    return this.projectService.getProjectLabels(projectId);
  }

  @Post(':projectId/project-labels')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Assign project-level labels to a project' })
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
  async permanentDeleteProject(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectService.permanentDeleteProject(projectId, userId);
  }
}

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
import { LabelService } from './label.service';
import {
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ReorderLabelsDto,
  CreateLabelDto,
  UpdateLabelDto,
  QueryLabelDto,
} from './dto/label.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { ProjectAccessGuard, ProjectRoles } from '@/modules/project/project/access';

const PERSONAL_LABEL_ALIASES = new Set([
  'personal',
  'me',
  'user',
  'null',
  'undefined',
  'default',
  '',
]);

function normalizeLabelProjectId(
  projectId?: string | null,
  userId?: string,
): string | undefined {
  if (!projectId) return undefined;
  const trimmed = projectId.trim();
  if (PERSONAL_LABEL_ALIASES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  if (userId && trimmed.toLowerCase() === userId.trim().toLowerCase()) {
    return undefined;
  }
  return trimmed;
}

@ApiTags('Work Item Labels')
@ApiBearerAuth('JWT-auth')
@Controller(['api/v1', 'api'])
@UseGuards(JwtAuthGuard)
export class LabelController {
  constructor(private readonly labelService: LabelService) {}

  // ── 1. Project-Scoped Endpoints (Canonical) ──────────────────────────────

  @Get('projects/:projectId/labels')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'List all project labels with hierarchical sub-labels',
  })
  @ApiResponse({ status: 200, description: 'Project labels tree' })
  async getProjectLabels(
    @Param('projectId') projectId: string,
    @Query() query?: QueryLabelDto,
    @CurrentUser('id') userId?: string,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(projectId, userId);
    if (!normalizedProjectId && userId) {
      return this.labelService.getLabels(userId, query?.type, undefined);
    }
    return this.labelService.getProjectLabels(
      normalizedProjectId || projectId,
      query?.type,
    );
  }

  @Post('projects/:projectId/labels')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Create a new project label' })
  @ApiResponse({ status: 201, description: 'Label created successfully' })
  async createProjectLabel(
    @Param('projectId') projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectLabelDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(projectId, userId);
    if (!normalizedProjectId) {
      return this.labelService.createLabel(userId, {
        ...dto,
        projectId: undefined,
      });
    }
    return this.labelService.createProjectLabel(
      normalizedProjectId,
      userId,
      dto,
    );
  }

  @Get('projects/:projectId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Get details of a specific project label' })
  async getProjectLabelById(
    @Param('projectId') projectId: string,
    @Param('labelId') labelId: string,
  ) {
    return this.labelService.getProjectLabelById(projectId, labelId);
  }

  @Patch('projects/:projectId/labels/:labelId')
  @Put('projects/:projectId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Update project label attributes or parent',
  })
  async updateProjectLabel(
    @Param('projectId') projectId: string,
    @Param('labelId') labelId: string,
    @Body() dto: UpdateProjectLabelDto,
  ) {
    return this.labelService.updateProjectLabel(projectId, labelId, dto);
  }

  @Delete('projects/:projectId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Delete project label and detach from work items',
  })
  async deleteProjectLabel(
    @Param('projectId') projectId: string,
    @Param('labelId') labelId: string,
  ) {
    return this.labelService.deleteProjectLabel(projectId, labelId);
  }

  @Post('projects/:projectId/labels/reorder')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Reorder project labels sequence' })
  async reorderProjectLabels(
    @Param('projectId') projectId: string,
    @Body() dto: ReorderLabelsDto,
  ) {
    return this.labelService.reorderProjectLabels(projectId, dto);
  }

  // ── 2. Generic Labels Endpoints (Scoped to Project or User) ─────────────────

  @Get('labels')
  @ApiOperation({ summary: 'List user or project labels' })
  async getLabels(
    @CurrentUser('id') userId: string,
    @Query() query?: QueryLabelDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(
      query?.projectId,
      userId,
    );
    if (normalizedProjectId) {
      return this.labelService.getProjectLabels(
        normalizedProjectId,
        query?.type,
      );
    }
    return this.labelService.getLabels(userId, query?.type, undefined);
  }

  @Post('labels')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a label' })
  async createLabel(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateLabelDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(dto.projectId, userId);
    if (normalizedProjectId) {
      const { projectId: _projectId, ...projectLabelDto } = dto;
      return this.labelService.createProjectLabel(
        normalizedProjectId,
        userId,
        projectLabelDto,
      );
    }
    return this.labelService.createLabel(userId, {
      ...dto,
      projectId: undefined,
    });
  }

  @Patch('labels/:labelId')
  @Put('labels/:labelId')
  @ApiOperation({ summary: 'Update a label by ID' })
  async updateLabel(
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateLabelDto,
  ) {
    return this.labelService.updateLabel(labelId, dto, userId);
  }

  @Delete('labels/:labelId')
  @ApiOperation({ summary: 'Delete a label by ID' })
  async deleteLabel(
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.labelService.deleteLabel(labelId, userId);
  }
}

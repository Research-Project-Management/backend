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
  ImportLabelsDto,
} from './dto/label.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  ProjectRoles,
} from '@/modules/project/project/access';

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
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class LabelController {
  constructor(private readonly labelService: LabelService) {}

  // ── 1. Project-Scoped Endpoints (Canonical) ──────────────────────────────

  @Get('spaces/:spaceId/labels')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'List all project labels with hierarchical sub-labels',
  })
  @ApiResponse({ status: 200, description: 'Project labels tree' })
  async getProjectLabels(
    @Param('spaceId') spaceId: string,
    @Query() query?: QueryLabelDto,
    @CurrentUser('id') userId?: string,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    if (!normalizedProjectId && userId) {
      return this.labelService.getLabels(userId, query?.type, undefined);
    }
    return this.labelService.getProjectLabels(
      normalizedProjectId || spaceId,
      query?.type,
      userId,
    );
  }

  @Post('spaces/:spaceId/labels')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Create a new project label' })
  @ApiResponse({ status: 201, description: 'Label created successfully' })
  async createProjectLabel(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectLabelDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    if (!normalizedProjectId) {
      return this.labelService.createLabel(userId, {
        name: dto.name,
        color: dto.color,
        description: dto.description,
        parentId: dto.parentId,
        sortOrder: dto.sortOrder,
        type: dto.type,
        projectId: undefined,
      });
    }
    return this.labelService.createProjectLabel(
      normalizedProjectId,
      userId,
      dto,
    );
  }

  @Get('spaces/:spaceId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Get details of a specific project label' })
  async getProjectLabelById(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
  ) {
    return this.labelService.getProjectLabelById(spaceId, labelId);
  }

  @Patch('spaces/:spaceId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Update project label attributes or parent',
  })
  async updateProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @Body() dto: UpdateProjectLabelDto,
  ) {
    return this.labelService.updateProjectLabel(spaceId, labelId, dto);
  }

  @Delete('spaces/:spaceId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Delete project label and detach from work items',
  })
  async deleteProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
  ) {
    return this.labelService.deleteProjectLabel(spaceId, labelId);
  }

  @Post('spaces/:spaceId/labels/reorder')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Reorder project labels sequence' })
  async reorderProjectLabels(
    @Param('spaceId') spaceId: string,
    @Body() dto: ReorderLabelsDto,
  ) {
    return this.labelService.reorderProjectLabels(spaceId, dto);
  }

  @Post('spaces/:spaceId/labels/import')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Bulk import project labels' })
  @ApiResponse({ status: 201, description: 'Labels imported successfully' })
  async importProjectLabels(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: ImportLabelsDto,
  ) {
    return this.labelService.importProjectLabels(spaceId, userId, dto);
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
        userId,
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
      return this.labelService.createProjectLabel(normalizedProjectId, userId, {
        name: dto.name,
        color: dto.color,
        description: dto.description,
        parentId: dto.parentId,
        sortOrder: dto.sortOrder,
        type: dto.type,
      });
    }
    return this.labelService.createLabel(userId, {
      name: dto.name,
      color: dto.color,
      description: dto.description,
      parentId: dto.parentId,
      sortOrder: dto.sortOrder,
      type: dto.type,
      projectId: undefined,
    });
  }

  @Patch('labels/:labelId')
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

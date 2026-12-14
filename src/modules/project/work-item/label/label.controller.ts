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
import { isPersonalSpaceAlias } from '@/core';
import { LabelService } from './label.service';
import {
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ReorderLabelsDto,
  QueryLabelDto,
  ImportLabelsDto,
} from './dto/label.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  ProjectRoles,
} from '@/modules/project/project/access';

function normalizeLabelProjectId(
  projectId?: string | null,
  userId?: string,
): string | undefined {
  if (!projectId) return undefined;
  const trimmed = projectId.trim();
  if (isPersonalSpaceAlias(trimmed)) {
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

  // ── Space-Scoped Endpoints (Canonical) ───────────────────────────────────

  @Get('spaces/:spaceId/labels')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'List all project or personal labels with hierarchical sub-labels',
  })
  @ApiResponse({ status: 200, description: 'Space labels tree' })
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
  @ApiOperation({ summary: 'Create a new project or personal label' })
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
  @ApiOperation({ summary: 'Get details of a specific label' })
  async getProjectLabelById(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    if (!normalizedProjectId) {
      return this.labelService.getPersonalLabelById(labelId, userId);
    }
    return this.labelService.getProjectLabelById(normalizedProjectId, labelId);
  }

  @Patch('spaces/:spaceId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Update label attributes or parent',
  })
  async updateProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateProjectLabelDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    if (!normalizedProjectId) {
      return this.labelService.updateLabel(labelId, dto, userId);
    }
    return this.labelService.updateProjectLabel(
      normalizedProjectId,
      labelId,
      dto,
      userId,
    );
  }

  @Delete('spaces/:spaceId/labels/:labelId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Delete label and detach from work items',
  })
  async deleteProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    if (!normalizedProjectId) {
      return this.labelService.deleteLabel(labelId, userId);
    }
    return this.labelService.deleteProjectLabel(
      normalizedProjectId,
      labelId,
      userId,
    );
  }

  @Post('spaces/:spaceId/labels/reorder')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Reorder space labels sequence' })
  async reorderProjectLabels(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: ReorderLabelsDto,
  ) {
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    return this.labelService.reorderProjectLabels(
      normalizedProjectId || userId,
      dto,
    );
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
    const normalizedProjectId = normalizeLabelProjectId(spaceId, userId);
    return this.labelService.importProjectLabels(
      normalizedProjectId || spaceId,
      userId,
      dto,
    );
  }
}

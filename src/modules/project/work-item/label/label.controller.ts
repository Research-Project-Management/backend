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
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { LabelService } from './label.service';
import {
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ReorderLabelsDto,
  QueryLabelDto,
  ImportLabelsDto,
} from './dto/label.dto';
import {
  DeleteLabelResponseDto,
  ImportLabelsResponseDto,
  LabelDetailResponseDto,
  LabelListResponseDto,
  LabelMessageResponseDto,
} from './dto/label-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

function normalizeLabelSpaceId(
  spaceId?: string | null,
  userId?: string,
): string | undefined {
  if (!spaceId) return undefined;
  const trimmed = spaceId.trim();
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'List all project or personal labels with hierarchical sub-labels',
  })
  @ApiEnvelopeResponse(LabelListResponseDto, {
    description: 'Space labels tree',
  })
  async getProjectLabels(
    @Param('spaceId') spaceId: string,
    @Query() query?: QueryLabelDto,
    @CurrentUser('id') userId?: string,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId && userId) {
      return this.labelService.getLabels(userId, query?.type, userId);
    }
    return this.labelService.getProjectLabels(
      normalizedSpaceId || spaceId,
      query?.type,
      userId,
    );
  }

  @Post('spaces/:spaceId/labels')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Create a new project or personal label' })
  @ApiEnvelopeResponse(LabelDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Label created successfully',
  })
  async createProjectLabel(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectLabelDto,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId) {
      return this.labelService.createLabel(userId, {
        name: dto.name,
        color: dto.color,
        description: dto.description,
        parentId: dto.parentId,
        sortOrder: dto.sortOrder,
        type: dto.type,
        spaceId: undefined,
      });
    }
    return this.labelService.createProjectLabel(normalizedSpaceId, userId, dto);
  }

  @Get('spaces/:spaceId/labels/:labelId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get details of a specific label' })
  @ApiEnvelopeResponse(LabelDetailResponseDto, {
    description: 'Label details',
  })
  async getProjectLabelById(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId) {
      return this.labelService.getPersonalLabelById(labelId, userId);
    }
    return this.labelService.getProjectLabelById(normalizedSpaceId, labelId);
  }

  @Patch('spaces/:spaceId/labels/:labelId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({
    summary: 'Update label attributes or parent',
  })
  @ApiEnvelopeResponse(LabelDetailResponseDto, {
    description: 'Updated label',
  })
  async updateProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateProjectLabelDto,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId) {
      return this.labelService.updateLabel(labelId, dto, userId);
    }
    return this.labelService.updateProjectLabel(
      normalizedSpaceId,
      labelId,
      dto,
      userId,
    );
  }

  @Delete('spaces/:spaceId/labels/:labelId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({
    summary: 'Delete label and detach from work items',
  })
  @ApiEnvelopeResponse(DeleteLabelResponseDto, {
    description: 'Deleted label confirmation',
  })
  async deleteProjectLabel(
    @Param('spaceId') spaceId: string,
    @Param('labelId') labelId: string,
    @CurrentUser('id') userId: string,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId) {
      return this.labelService.deleteLabel(labelId, userId);
    }
    return this.labelService.deleteProjectLabel(
      normalizedSpaceId,
      labelId,
      userId,
    );
  }

  @Post('spaces/:spaceId/labels/reorder')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Reorder space labels sequence' })
  @ApiEnvelopeResponse(LabelMessageResponseDto, {
    description: 'Labels reordered successfully',
  })
  async reorderProjectLabels(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: ReorderLabelsDto,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    return this.labelService.reorderProjectLabels(
      normalizedSpaceId || userId,
      dto,
    );
  }

  @Post('spaces/:spaceId/labels/import')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_MANAGE_LABELS)
  @ApiOperation({ summary: 'Bulk import project labels' })
  @ApiEnvelopeResponse(ImportLabelsResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Labels imported successfully',
  })
  async importProjectLabels(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: ImportLabelsDto,
  ) {
    const normalizedSpaceId = normalizeLabelSpaceId(spaceId, userId);
    if (!normalizedSpaceId) {
      return this.labelService.importPersonalLabels(userId, dto);
    }
    return this.labelService.importProjectLabels(
      normalizedSpaceId,
      userId,
      dto,
    );
  }
}

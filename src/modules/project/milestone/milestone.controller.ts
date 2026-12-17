import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { MilestoneService } from './milestone.service';
import {
  CreateMilestoneDto,
  LinkMilestoneWorkItemsDto,
  QueryMilestoneDto,
  UpdateMilestoneDto,
} from './dto/milestone.dto';
import {
  DeleteMilestoneResponseDto,
  MilestoneDetailResponseDto,
  MilestoneListResponseDto,
  MilestoneResponseDto,
} from './dto/milestone-response.dto';

@ApiTags('Project Milestones')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AuthzGuard)
@Controller('api/v1/spaces/:spaceId/milestones')
export class MilestoneController {
  constructor(private readonly milestoneService: MilestoneService) {}

  @Get()
  @RequirePermission(Permission.MILESTONE_READ)
  @ApiOperation({ summary: 'List milestones for a project with progress' })
  @ApiEnvelopeResponse(MilestoneListResponseDto, {
    description: 'List milestones for a project with progress',
  })
  async list(
    @ResolvedSpace() spaceId: string,
    @Query() query: QueryMilestoneDto,
  ) {
    return this.milestoneService.list(spaceId, query);
  }

  @Get(':milestoneId')
  @RequirePermission(Permission.MILESTONE_READ)
  @ApiOperation({ summary: 'Get milestone details with linked work items' })
  @ApiEnvelopeResponse(MilestoneDetailResponseDto, {
    description: 'Milestone details with linked work items',
  })
  async findOne(
    @ResolvedSpace() spaceId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ) {
    return this.milestoneService.findById(spaceId, milestoneId);
  }

  @Post()
  @RequirePermission(Permission.MILESTONE_CREATE)
  @ApiOperation({ summary: 'Create a new project milestone' })
  @ApiEnvelopeResponse(MilestoneResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Milestone created successfully',
  })
  async create(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateMilestoneDto,
  ) {
    return this.milestoneService.create(spaceId, userId, dto);
  }

  @Patch(':milestoneId')
  @RequirePermission(Permission.MILESTONE_UPDATE)
  @ApiOperation({ summary: 'Update an existing project milestone' })
  @ApiEnvelopeResponse(MilestoneResponseDto, {
    description: 'Milestone updated successfully',
  })
  async update(
    @ResolvedSpace() spaceId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: UpdateMilestoneDto,
  ) {
    return this.milestoneService.update(spaceId, milestoneId, dto);
  }

  @Delete(':milestoneId')
  @RequirePermission(Permission.MILESTONE_DELETE)
  @ApiOperation({ summary: 'Delete a project milestone (work items remain)' })
  @ApiEnvelopeResponse(DeleteMilestoneResponseDto, {
    description: 'Milestone deleted successfully',
  })
  async remove(
    @ResolvedSpace() spaceId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ) {
    return this.milestoneService.remove(spaceId, milestoneId);
  }

  @Post(':milestoneId/work-items')
  @RequirePermission(Permission.MILESTONE_UPDATE)
  @ApiOperation({ summary: 'Link work items to a milestone' })
  @ApiEnvelopeResponse(MilestoneDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Work items linked to milestone',
  })
  async linkWorkItems(
    @ResolvedSpace() spaceId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: LinkMilestoneWorkItemsDto,
  ) {
    return this.milestoneService.linkWorkItems(
      spaceId,
      milestoneId,
      dto.workItemIds,
    );
  }

  @Delete(':milestoneId/work-items/:workItemId')
  @RequirePermission(Permission.MILESTONE_UPDATE)
  @ApiOperation({ summary: 'Unlink a work item from a milestone' })
  @ApiEnvelopeResponse(MilestoneDetailResponseDto, {
    description: 'Work item unlinked from milestone',
  })
  async unlinkWorkItem(
    @ResolvedSpace() spaceId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Param('workItemId', ParseUUIDPipe) workItemId: string,
  ) {
    return this.milestoneService.unlinkWorkItem(
      spaceId,
      milestoneId,
      workItemId,
    );
  }
}

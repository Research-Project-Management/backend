import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  RequirePermission as RequireProjectPermissions,
  Permission,
} from '../project/access';
import { MilestoneService } from './milestone.service';
import {
  CreateMilestoneDto,
  LinkMilestoneWorkItemsDto,
  QueryMilestoneDto,
  UpdateMilestoneDto,
} from './dto/milestone.dto';

@ApiTags('Project Milestones')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
@Controller([
  'projects/:projectId/milestones',
  'api/projects/:projectId/milestones',
  'api/v1/projects/:projectId/milestones',
])
export class MilestoneController {
  constructor(private readonly milestoneService: MilestoneService) {}

  @Get()
  @RequireProjectPermissions(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'List milestones for a project with progress' })
  async list(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query() query: QueryMilestoneDto,
  ) {
    return this.milestoneService.list(projectId, query);
  }

  @Get(':milestoneId')
  @RequireProjectPermissions(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get milestone details with linked work items' })
  async findOne(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ) {
    return this.milestoneService.findById(projectId, milestoneId);
  }

  @Post()
  @RequireProjectPermissions(Permission.WORK_ITEM_CREATE)
  @ApiOperation({ summary: 'Create a new project milestone' })
  async create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateMilestoneDto,
  ) {
    return this.milestoneService.create(projectId, userId, dto);
  }

  @Patch(':milestoneId')
  @RequireProjectPermissions(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Update an existing project milestone' })
  async update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: UpdateMilestoneDto,
  ) {
    return this.milestoneService.update(projectId, milestoneId, dto);
  }

  @Delete(':milestoneId')
  @RequireProjectPermissions(Permission.WORK_ITEM_DELETE)
  @ApiOperation({ summary: 'Delete a project milestone (work items remain)' })
  async remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
  ) {
    return this.milestoneService.remove(projectId, milestoneId);
  }

  @Post(':milestoneId/work-items')
  @RequireProjectPermissions(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Link work items to a milestone' })
  async linkWorkItems(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Body() dto: LinkMilestoneWorkItemsDto,
  ) {
    return this.milestoneService.linkWorkItems(
      projectId,
      milestoneId,
      dto.workItemIds,
    );
  }

  @Delete(':milestoneId/work-items/:workItemId')
  @RequireProjectPermissions(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Unlink a work item from a milestone' })
  async unlinkWorkItem(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('milestoneId', ParseUUIDPipe) milestoneId: string,
    @Param('workItemId', ParseUUIDPipe) workItemId: string,
  ) {
    return this.milestoneService.unlinkWorkItem(
      projectId,
      milestoneId,
      workItemId,
    );
  }
}

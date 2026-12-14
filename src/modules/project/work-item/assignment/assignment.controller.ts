import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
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
import { AssignmentService } from './assignment.service';
import {
  AssignWorkItemDto,
  BulkAssignWorkItemDto,
  SetAssigneesDto,
  AddAssigneeDto,
} from './dto/assignment.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  ProjectRoles,
} from '@/modules/project/project/access';

@ApiTags('Work Item Assignments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class AssignmentController {
  constructor(private readonly assignmentService: AssignmentService) {}

  @Get('spaces/:spaceId/work-items/assignees')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'Get eligible assignees for work items in a project',
  })
  @ApiResponse({
    status: 200,
    description:
      'List of active project members with owner or contributor roles',
  })
  async getEligibleAssignees(@Param('spaceId') spaceId: string) {
    return this.assignmentService.getEligibleAssignees(spaceId);
  }

  @Post('spaces/:spaceId/work-items/:workItemId/assign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Assign or unassign a work item to an eligible project member',
  })
  @ApiResponse({
    status: 200,
    description: 'WorkItem assignment updated successfully',
  })
  async assignWorkItem(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() assignWorkItemDto: AssignWorkItemDto,
  ) {
    return this.assignmentService.assignWorkItem(
      spaceId,
      workItemId,
      assignWorkItemDto.assigneeId ?? assignWorkItemDto.assignee ?? null,
      userId,
    );
  }

  @Post('spaces/:spaceId/work-items/:workItemId/unassign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Unassign a work item',
  })
  @ApiResponse({ status: 200, description: 'WorkItem unassigned successfully' })
  async unassignWorkItem(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.assignmentService.unassignWorkItem(spaceId, workItemId, userId);
  }

  @Post('spaces/:spaceId/work-items/bulk-assign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Bulk assign multiple work items to a member',
  })
  @ApiResponse({ status: 200, description: 'Work items updated count' })
  async bulkAssign(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() bulkAssignWorkItemDto: BulkAssignWorkItemDto,
  ) {
    return this.assignmentService.bulkAssign(
      spaceId,
      bulkAssignWorkItemDto,
      userId,
    );
  }

  // ── MULTI-ASSIGNEE ENDPOINTS ────────────────────────────────────────────────

  @Get('spaces/:spaceId/work-items/:workItemId/assignees')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'Get all assignees (primary + co-assignees) of a work item',
  })
  @ApiResponse({
    status: 200,
    description: 'Ordered list of assignee user objects',
  })
  async getAssignees(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
  ) {
    return this.assignmentService.getAssignees(spaceId, workItemId);
  }

  @Put('spaces/:spaceId/work-items/:workItemId/assignees')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary:
      'Replace the full assignee list of a work item. First entry becomes primary assignee.',
  })
  @ApiResponse({
    status: 200,
    description: 'Updated assignee list and primary assignee ID',
  })
  async setAssignees(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() setAssigneesDto: SetAssigneesDto,
  ) {
    return this.assignmentService.setAssignees(
      spaceId,
      workItemId,
      setAssigneesDto,
      userId,
    );
  }

  @Post('spaces/:spaceId/work-items/:workItemId/assignees')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({
    summary: 'Add a single co-assignee to a work item (idempotent)',
  })
  @ApiResponse({ status: 200, description: 'Updated assignee list' })
  async addAssignee(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() addAssigneeDto: AddAssigneeDto,
  ) {
    return this.assignmentService.addAssignee(
      spaceId,
      workItemId,
      addAssigneeDto,
      userId,
    );
  }

  @Delete('spaces/:spaceId/work-items/:workItemId/assignees/:targetUserId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Remove a co-assignee from a work item' })
  @ApiResponse({
    status: 200,
    description: 'Updated assignee list after removal',
  })
  async removeAssignee(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @Param('targetUserId') targetUserId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.assignmentService.removeAssignee(
      spaceId,
      workItemId,
      targetUserId,
      userId,
    );
  }
}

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
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { AssignmentService } from './assignment.service';
import {
  AssignWorkItemDto,
  BulkAssignWorkItemDto,
  SetAssigneesDto,
  AddAssigneeDto,
} from './dto/assignment.dto';
import {
  AssignWorkItemResponseDto,
  BulkAssignResponseDto,
  EligibleAssigneesResponseDto,
  WorkItemAssigneeIdsResponseDto,
  WorkItemAssigneesResponseDto,
} from './dto/assignment-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

@ApiTags('Work Item Assignments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class AssignmentController {
  constructor(private readonly assignmentService: AssignmentService) {}

  @Get('spaces/:spaceId/work-items/assignees')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'Get eligible assignees for work items in a project',
  })
  @ApiEnvelopeResponse(EligibleAssigneesResponseDto, {
    description:
      'List of active project members with owner or contributor roles',
  })
  async getEligibleAssignees(@Param('spaceId') spaceId: string) {
    return this.assignmentService.getEligibleAssignees(spaceId);
  }

  @Post('spaces/:spaceId/work-items/:workItemId/assign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({
    summary: 'Assign or unassign a work item to an eligible project member',
  })
  @ApiEnvelopeResponse(AssignWorkItemResponseDto, {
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({
    summary: 'Unassign a work item',
  })
  @ApiEnvelopeResponse(AssignWorkItemResponseDto, {
    description: 'WorkItem unassigned successfully',
  })
  async unassignWorkItem(
    @Param('spaceId') spaceId: string,
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.assignmentService.unassignWorkItem(spaceId, workItemId, userId);
  }

  @Post('spaces/:spaceId/work-items/bulk-assign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({
    summary: 'Bulk assign multiple work items to a member',
  })
  @ApiEnvelopeResponse(BulkAssignResponseDto, {
    description: 'Work items updated count',
  })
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'Get all assignees (primary + co-assignees) of a work item',
  })
  @ApiEnvelopeResponse(WorkItemAssigneesResponseDto, {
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({
    summary:
      'Replace the full assignee list of a work item. First entry becomes primary assignee.',
  })
  @ApiEnvelopeResponse(WorkItemAssigneeIdsResponseDto, {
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({
    summary: 'Add a single co-assignee to a work item (idempotent)',
  })
  @ApiEnvelopeResponse(WorkItemAssigneeIdsResponseDto, {
    description: 'Updated assignee list',
  })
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
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_ASSIGN)
  @ApiOperation({ summary: 'Remove a co-assignee from a work item' })
  @ApiEnvelopeResponse(WorkItemAssigneeIdsResponseDto, {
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

import {
  Controller,
  Get,
  Post,
  Put,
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
import {
  CreateWorkItemDto,
  UpdateWorkItemDto,
  QueryWorkItemDto,
  ReorderWorkItemDto,
  BulkUpdateWorkItemDto,
  BulkDeleteWorkItemDto,
  DuplicateWorkItemDto,
} from './dto/core.dto';
import {
  WorkItemBulkCountResponseDto,
  WorkItemDetailResponseDto,
  WorkItemMessageResponseDto,
  WorkItemMutationWithMessageResponseDto,
  WorkItemResponseDto,
  WorkItemWrapperResponseDto,
} from './dto/work-item-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Planning Work Items')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class CoreController {
  constructor(private readonly coreService: CoreService) {}

  @Get('work-items')
  @ApiOperation({
    summary:
      'Get current user work items across projects with optional filters',
  })
  @ApiEnvelopeResponse(WorkItemResponseDto, {
    isArray: true,
    description: 'Work items assigned to current user',
  })
  async getUserWorkItems(
    @CurrentUser('id') userId: string,
    @Query() queryWorkItemDto: QueryWorkItemDto,
  ) {
    return this.coreService.getUserWorkItems(userId, queryWorkItemDto);
  }

  @Get('spaces/:spaceId/work-items')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'Get all work items in a project with optional filters',
  })
  @ApiEnvelopeResponse(WorkItemResponseDto, {
    isArray: true,
    description: 'Work items in project',
  })
  async getProjectWorkItems(
    @ResolvedSpace() spaceId: string,
    @Query() queryWorkItemDto: QueryWorkItemDto,
  ) {
    return this.coreService.getProjectWorkItems(spaceId, queryWorkItemDto);
  }

  @Get('work-items/:workItemId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get a single work item by ID or identifier' })
  @ApiEnvelopeResponse(WorkItemDetailResponseDto, {
    description: 'Work item details',
  })
  async getWorkItemById(@Param('workItemId') workItemId: string) {
    return this.coreService.getWorkItemById(workItemId);
  }

  @Post('spaces/:spaceId/work-items')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_CREATE)
  @ApiOperation({ summary: 'Create a new work item in a project' })
  @ApiEnvelopeResponse(WorkItemWrapperResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Created work item',
  })
  async createWorkItem(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() createWorkItemDto: CreateWorkItemDto,
  ) {
    return this.coreService.createWorkItem(spaceId, userId, createWorkItemDto);
  }

  @Put('work-items/:workItemId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Update a work item' })
  @ApiEnvelopeResponse(WorkItemWrapperResponseDto, {
    description: 'Updated work item',
  })
  async updateWorkItem(
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() updateWorkItemDto: UpdateWorkItemDto,
  ) {
    return this.coreService.updateWorkItem(
      workItemId,
      updateWorkItemDto,
      userId,
    );
  }

  @Delete('work-items/:workItemId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_DELETE)
  @ApiOperation({ summary: 'Delete a work item' })
  @ApiEnvelopeResponse(WorkItemMessageResponseDto, {
    description: 'Work item deleted successfully',
  })
  async deleteWorkItem(
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.coreService.deleteWorkItem(workItemId, userId);
  }

  @Post('work-items/:workItemId/children')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_CREATE)
  @ApiOperation({
    summary: 'Create a child work item under a parent work item',
  })
  @ApiEnvelopeResponse(WorkItemWrapperResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Created child work item',
  })
  async createChildWorkItem(
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() createWorkItemDto: CreateWorkItemDto,
  ) {
    return this.coreService.createChildWorkItem(
      workItemId,
      userId,
      createWorkItemDto,
    );
  }

  @Put('work-items/:workItemId/reorder')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Reorder a work item in Kanban or List view' })
  @ApiEnvelopeResponse(WorkItemMessageResponseDto, {
    description: 'Work item reordered successfully',
  })
  async reorderWorkItem(
    @Body('workItemId') workItemIdFromBody: string | undefined,
    @Param('workItemId') workItemIdFromParam: string | undefined,
    @Body() reorderWorkItemDto: ReorderWorkItemDto,
    @CurrentUser('id') userId?: string,
  ) {
    const targetWorkItemId =
      workItemIdFromParam ||
      workItemIdFromBody ||
      reorderWorkItemDto?.workItemId ||
      '';
    return this.coreService.reorderWorkItem(
      targetWorkItemId,
      reorderWorkItemDto,
      userId,
    );
  }

  @Put('spaces/:spaceId/work-items/bulk')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Bulk update multiple work items' })
  @ApiEnvelopeResponse(WorkItemBulkCountResponseDto, {
    description: 'Bulk updated work items count',
  })
  async bulkUpdate(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() bulkUpdateWorkItemDto: BulkUpdateWorkItemDto,
  ) {
    const effectiveSpaceId = spaceId || bulkUpdateWorkItemDto.spaceId || '';
    return this.coreService.bulkUpdate(
      effectiveSpaceId,
      bulkUpdateWorkItemDto,
      userId,
    );
  }

  @Post('spaces/:spaceId/work-items/bulk-delete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_DELETE)
  @ApiOperation({ summary: 'Bulk delete multiple work items' })
  @ApiEnvelopeResponse(WorkItemBulkCountResponseDto, {
    description: 'Bulk deleted work items count',
  })
  async bulkDelete(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() bulkDeleteWorkItemDto: BulkDeleteWorkItemDto,
  ) {
    const effectiveSpaceId = spaceId || bulkDeleteWorkItemDto.spaceId || '';
    return this.coreService.bulkDelete(
      effectiveSpaceId,
      bulkDeleteWorkItemDto,
      userId,
    );
  }

  @Post('work-items/:workItemId/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_CREATE)
  @ApiOperation({ summary: 'Duplicate a work item' })
  @ApiEnvelopeResponse(WorkItemMutationWithMessageResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Duplicated work item',
  })
  async duplicateWorkItem(
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() duplicateWorkItemDto: DuplicateWorkItemDto,
  ) {
    return this.coreService.duplicateWorkItem(
      workItemId,
      userId,
      duplicateWorkItemDto?.destinationSpaceId,
    );
  }

  @Post('work-items/:workItemId/convert-to-root')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Convert a child work item to a root work item' })
  @ApiEnvelopeResponse(WorkItemMutationWithMessageResponseDto, {
    description: 'Converted work item to root',
  })
  async convertToRootWorkItem(@Param('workItemId') workItemId: string) {
    return this.coreService.convertToRootWorkItem(workItemId);
  }
}

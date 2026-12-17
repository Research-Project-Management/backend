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
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { StateService } from './state.service';
import {
  CreateStateDto,
  UpdateStateDto,
  ReorderStatesDto,
} from './dto/state.dto';
import {
  DeleteWorkItemStateResponseDto,
  WorkItemStateDto,
  WorkItemStateListResponseDto,
  WorkItemStateMutationResponseDto,
} from './dto/state-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Work Item States')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class StateController {
  constructor(private readonly stateService: StateService) {}

  @Get('spaces/:spaceId/states')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'List all project work item states with lifecycle groups',
  })
  @ApiEnvelopeResponse(WorkItemStateListResponseDto, {
    description: 'List of states grouped by sequence and lifecycle group',
  })
  async getStates(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId?: string,
  ) {
    return this.stateService.getStates(spaceId, userId);
  }

  @Get('spaces/:spaceId/states/counts')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'Get active work item counts by state in a project',
  })
  @ApiResponse({
    status: 200,
    description: 'Map of stateId to WorkItem count',
    schema: {
      type: 'object',
      required: ['success', 'data', 'timestamp'],
      properties: {
        success: { type: 'boolean', enum: [true] },
        data: {
          type: 'object',
          additionalProperties: { type: 'integer' },
        },
        timestamp: { type: 'string', format: 'date-time' },
        requestId: { type: 'string' },
      },
    },
  })
  async getStateWorkItemCounts(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId?: string,
  ) {
    return this.stateService.getStateWorkItemCounts(spaceId, userId);
  }

  @Get('spaces/:spaceId/states/:stateId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get details of a specific state' })
  @ApiEnvelopeResponse(WorkItemStateDto, { description: 'State details' })
  async getStateById(
    @ResolvedSpace() spaceId: string,
    @Param('stateId') stateId: string,
    @CurrentUser('id') userId?: string,
  ) {
    return this.stateService.getStateById(spaceId, stateId, userId);
  }

  @Post('spaces/:spaceId/states')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary:
      'Create a new work item state with group categorization (Admin only)',
  })
  @ApiEnvelopeResponse(WorkItemStateMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Created state object',
  })
  async createState(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() createStateDto: CreateStateDto,
  ) {
    return this.stateService.createState(spaceId, createStateDto, userId);
  }

  @Put('spaces/:spaceId/states/reorder')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary:
      'Reorder states sequence and optionally update groups (Admin only)',
  })
  @ApiEnvelopeResponse(WorkItemStateListResponseDto, {
    description: 'Updated list of states',
  })
  async reorderStates(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() reorderStatesDto: ReorderStatesDto,
  ) {
    return this.stateService.reorderStates(spaceId, reorderStatesDto, userId);
  }

  @Post('spaces/:spaceId/states/reset')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary: 'Reset project states to the 5 default preset states (Admin only)',
  })
  @ApiEnvelopeResponse(WorkItemStateListResponseDto, {
    description: 'Standard preset states',
  })
  async resetStates(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.stateService.resetToDefaultStates(spaceId, userId);
  }

  @Put('spaces/:spaceId/states/:stateId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary: 'Update state name, color, group, or default flag (Admin only)',
  })
  @ApiEnvelopeResponse(WorkItemStateMutationResponseDto, {
    description: 'Updated state object',
  })
  async updateState(
    @ResolvedSpace() spaceId: string,
    @Param('stateId') stateId: string,
    @CurrentUser('id') userId: string,
    @Body() updateStateDto: UpdateStateDto,
  ) {
    return this.stateService.updateState(
      spaceId,
      stateId,
      updateStateDto,
      userId,
    );
  }

  @Delete('spaces/:spaceId/states/:stateId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary: 'Delete a state with safe WorkItem migration rules',
  })
  @ApiQuery({
    name: 'targetStateId',
    required: false,
    description: 'Target state ID to migrate active work items to',
  })
  @ApiQuery({
    name: 'targetColumnId',
    required: false,
    description: 'Backwards-compatibility alias for targetStateId',
  })
  @ApiEnvelopeResponse(DeleteWorkItemStateResponseDto, {
    description: 'Updated states after deletion and migration',
  })
  async deleteState(
    @ResolvedSpace() spaceId: string,
    @Param('stateId') stateId: string,
    @Query('targetStateId') targetStateId?: string,
    @Query('targetColumnId') targetColumnId?: string,
    @Query('fallbackStateId') fallbackStateId?: string,
    @CurrentUser('id') userId?: string,
  ) {
    const fallbackId = targetStateId || targetColumnId || fallbackStateId;
    return this.stateService.deleteState(spaceId, stateId, fallbackId, userId);
  }
}

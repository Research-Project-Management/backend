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
import { StateService } from './state.service';
import {
  CreateStateDto,
  UpdateStateDto,
  ReorderStatesDto,
} from './dto/state.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { ProjectAccessGuard, ProjectRoles } from '@/modules/project/project/access';

@ApiTags('Work Item States')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class StateController {
  constructor(private readonly stateService: StateService) {}

  @Get('spaces/:spaceId/states')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'List all project work item states with lifecycle groups',
  })
  @ApiResponse({
    status: 200,
    description: 'List of states grouped by sequence and lifecycle group',
  })
  async getStates(@Param('spaceId') projectId: string) {
    return this.stateService.getStates(projectId);
  }

  @Get('spaces/:spaceId/states/counts')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({
    summary: 'Get active work item counts by state in a project',
  })
  @ApiResponse({
    status: 200,
    description: 'Map of stateId to WorkItem count',
  })
  async getStateWorkItemCounts(@Param('spaceId') projectId: string) {
    return this.stateService.getStateWorkItemCounts(projectId);
  }

  @Get('spaces/:spaceId/states/:stateId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Get details of a specific state' })
  @ApiResponse({ status: 200, description: 'State details' })
  async getStateById(
    @Param('spaceId') projectId: string,
    @Param('stateId') stateId: string,
  ) {
    return this.stateService.getStateById(projectId, stateId);
  }

  @Post('spaces/:spaceId/states')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary:
      'Create a new work item state with group categorization (Admin only)',
  })
  @ApiResponse({ status: 201, description: 'Created state object' })
  async createState(
    @Param('spaceId') projectId: string,
    @CurrentUser('id') userId: string,
    @Body() createStateDto: CreateStateDto,
  ) {
    return this.stateService.createState(projectId, createStateDto, userId);
  }

  @Put('spaces/:spaceId/states/reorder')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary:
      'Reorder states sequence and optionally update groups (Admin only)',
  })
  @ApiResponse({ status: 200, description: 'Updated list of states' })
  async reorderStates(
    @Param('spaceId') projectId: string,
    @CurrentUser('id') userId: string,
    @Body() reorderStatesDto: ReorderStatesDto,
  ) {
    return this.stateService.reorderStates(projectId, reorderStatesDto, userId);
  }

  @Post('spaces/:spaceId/states/reset')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Reset project states to the 5 default preset states (Admin only)',
  })
  @ApiResponse({ status: 200, description: 'Standard preset states' })
  async resetStates(
    @Param('spaceId') projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.stateService.resetToDefaultStates(projectId, userId);
  }

  @Put('spaces/:spaceId/states/:stateId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Update state name, color, group, or default flag (Admin only)',
  })
  @ApiResponse({ status: 200, description: 'Updated state object' })
  async updateState(
    @Param('spaceId') projectId: string,
    @Param('stateId') stateId: string,
    @CurrentUser('id') userId: string,
    @Body() updateStateDto: UpdateStateDto,
  ) {
    return this.stateService.updateState(
      projectId,
      stateId,
      updateStateDto,
      userId,
    );
  }

  @Delete('spaces/:spaceId/states/:stateId')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner')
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
  @ApiResponse({
    status: 200,
    description: 'Updated states after deletion and migration',
  })
  async deleteState(
    @Param('spaceId') projectId: string,
    @Param('stateId') stateId: string,
    @Query('targetStateId') targetStateId?: string,
    @Query('targetColumnId') targetColumnId?: string,
    @Query('fallbackStateId') fallbackStateId?: string,
    @CurrentUser('id') userId?: string,
  ) {
    const fallbackId = targetStateId || targetColumnId || fallbackStateId;
    return this.stateService.deleteState(
      projectId,
      stateId,
      fallbackId,
      userId,
    );
  }
}

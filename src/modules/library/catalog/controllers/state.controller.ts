import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  Post,
  Body,
  Put,
  Patch,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  ProjectRoles,
  ProjectAccessGuard,
} from '@/modules/project/project/access';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { StateService } from '@/modules/library/catalog/services/state.service';
import {
  UpdateStateDto,
  GetBatchStatesDto,
} from '@/modules/library/catalog/dto/state.dto';

@ApiTags('Library Reading State')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/items/:itemId/state')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
export class StateController {
  constructor(protected readonly stateService: StateService) {}

  @Get()
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Get user reading state for an item' })
  async getState(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.stateService.getState(userId, itemId, projectId);
  }

  @Put()
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Update user reading state for an item' })
  async updateState(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateStateDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.stateService.updateState(userId, itemId, dto, projectId);
  }

  @Patch()
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Patch user reading state for an item' })
  async patchState(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateStateDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    return this.updateState(
      userId,
      itemId,
      dto,
      queryProjectId,
      paramProjectId,
    );
  }

  @Post('mark-read')
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark item as read' })
  async markAsRead(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.stateService.markAsRead(userId, itemId, projectId);
  }
}

@ApiTags('Library Reading State')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/state')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
export class StateBatchController {
  constructor(protected readonly stateService: StateService) {}

  @Post('batch')
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get batch reading states for items' })
  async getBatchStates(
    @CurrentUser('id') userId: string,
    @Body() dto?: GetBatchStatesDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.stateService.getBatchStates(
      userId,
      dto?.itemIds || [],
      projectId,
    );
  }
}

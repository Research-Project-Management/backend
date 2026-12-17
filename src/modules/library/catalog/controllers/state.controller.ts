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
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiExtraModels,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { StateService } from '@/modules/library/catalog/services/state.service';
import {
  UpdateStateDto,
  GetBatchStatesDto,
} from '@/modules/library/catalog/dto/state.dto';
import { ReadingStateResponseDto } from '@/modules/library/catalog/dto/catalog-meta-response.dto';

@ApiTags('Library Reading State')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/items/:itemId/state')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class StateController {
  constructor(protected readonly stateService: StateService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get user reading state for an item' })
  @ApiEnvelopeResponse(ReadingStateResponseDto)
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
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Update user reading state for an item' })
  @ApiEnvelopeResponse(ReadingStateResponseDto)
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
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Patch user reading state for an item' })
  @ApiEnvelopeResponse(ReadingStateResponseDto)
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
  @RequirePermission(Permission.LIBRARY_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark item as read' })
  @ApiEnvelopeResponse(ReadingStateResponseDto)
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
@ApiExtraModels(ReadingStateResponseDto)
@Controller('api/v1/spaces/:spaceId/library/state')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class StateBatchController {
  constructor(protected readonly stateService: StateService) {}

  @Post('batch')
  @RequirePermission(Permission.LIBRARY_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get batch reading states for items' })
  @ApiResponse({
    status: HttpStatus.OK,
    schema: {
      type: 'object',
      required: ['success', 'data', 'timestamp'],
      properties: {
        success: { type: 'boolean', enum: [true] },
        data: {
          type: 'object',
          additionalProperties: {
            $ref: getSchemaPath(ReadingStateResponseDto),
          },
        },
        timestamp: { type: 'string', format: 'date-time' },
      },
    },
  })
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

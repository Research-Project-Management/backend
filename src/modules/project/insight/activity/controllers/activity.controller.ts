import {
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { EntityType } from '@prisma/client';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import {
  GetEntityActivityQueryDto,
  GetProjectActivityQueryDto,
  GetRecentActivityQueryDto,
} from '../dto/activity-query.dto';
import {
  ActivityEventItemResponseDto,
  ProjectActivityFeedResponseDto,
  RecentItemResponse,
} from '../dto/activity-response.dto';
import { ActivityService } from '../services/activity.service';

@ApiTags('Activity')
@ApiBearerAuth('JWT-auth')
@Controller()
@UseGuards(JwtAuthGuard)
export class ActivityController {
  constructor(private readonly activityService: ActivityService) {}

  @Get('api/v1/activities/recent')
  @ApiOperation({ summary: 'Get user recent interacted items' })
  @ApiEnvelopeResponse(RecentItemResponse, {
    isArray: true,
    description: 'User recent interacted items',
  })
  getRecentItems(
    @CurrentUser('id') userId: string,
    @Query() query: GetRecentActivityQueryDto,
  ) {
    return this.activityService.getRecentItems(
      query.spaceId,
      userId,
      query.limit ?? 10,
    );
  }

  @Get('api/v1/spaces/:spaceId/activities')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project activity feed' })
  @ApiEnvelopeResponse(ProjectActivityFeedResponseDto, {
    description: 'Paginated project activity feed',
  })
  getProjectActivityFeed(
    @ResolvedSpace() spaceId: string,
    @Query() query: GetProjectActivityQueryDto,
  ) {
    return this.activityService.getProjectFeed(spaceId, {
      page: query.page,
      limit: query.limit,
      entityType: query.entityType,
      entityTypes: query.entityTypes,
      actorId: query.actorId,
      actorIds: query.actorIds,
      from: query.from,
      to: query.to,
    });
  }

  @Get('api/v1/activities/entity/:entityType/:entityId')
  @ApiOperation({ summary: 'Get append-only activity history for an entity' })
  @ApiEnvelopeResponse(ActivityEventItemResponseDto, {
    isArray: true,
    description: 'Append-only activity history for an entity',
  })
  getEntityHistory(
    @Param('entityType', new ParseEnumPipe(EntityType)) entityType: EntityType,
    @Param('entityId', ParseUUIDPipe) entityId: string,
    @Query() query: GetEntityActivityQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.activityService.getEntityHistory(
      entityType,
      entityId,
      query.limit ?? 20,
      userId,
    );
  }
}

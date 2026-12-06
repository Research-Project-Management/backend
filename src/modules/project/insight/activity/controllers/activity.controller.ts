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
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  ProjectRoles,
} from '@/modules/project/project/access';
import {
  GetEntityActivityQueryDto,
  GetProjectActivityQueryDto,
  GetRecentActivityQueryDto,
} from '../dto/activity-query.dto';
import { ActivityService } from '../services/activity.service';

@ApiTags('Activity')
@ApiBearerAuth('JWT-auth')
@Controller()
@UseGuards(JwtAuthGuard)
export class ActivityController {
  constructor(private readonly activityService: ActivityService) {}

  @Get(['api/v1/activities/recent', 'api/activity/recent'])
  @ApiOperation({ summary: 'Get user recent interacted items' })
  getRecentItems(
    @CurrentUser('id') userId: string,
    @Query() query: GetRecentActivityQueryDto,
  ) {
    return this.activityService.getRecentItems(
      undefined,
      userId,
      query.limit ?? 10,
    );
  }

  @Get('api/v1/spaces/:spaceId/activities')
  @UseGuards(ProjectAccessGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Get project activity feed' })
  getProjectActivityFeed(
    @Param('spaceId', ParseUUIDPipe) projectId: string,
    @Query() query: GetProjectActivityQueryDto,
  ) {
    return this.activityService.getProjectFeed(projectId, {
      page: query.page,
      limit: query.limit,
      entityType: query.entityType,
      actorId: query.actorId,
      from: query.from,
      to: query.to,
    });
  }

  @Get('api/v1/activities/entity/:entityType/:entityId')
  @ApiOperation({ summary: 'Get append-only activity history for an entity' })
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

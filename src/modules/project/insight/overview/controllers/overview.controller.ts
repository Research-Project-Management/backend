import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ProjectOverviewSwaggerDto } from '../dto/project-overview-response.dto';
import { OverviewService } from '../overview.service';
import type { ProjectOverview } from '../types/overview.types';

@ApiTags('Project Overview')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.PROJECT_READ)
@Controller('api/v1/spaces/:spaceId/overview')
export class OverviewController {
  constructor(private readonly overviewService: OverviewService) {}

  @Get()
  @ApiOperation({
    summary:
      'Get project identity, lifecycle state, progress summaries, contributors, and recent assets',
  })
  @ApiEnvelopeResponse(ProjectOverviewSwaggerDto, {
    description: 'Project overview payload',
  })
  getProjectOverview(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<ProjectOverview> {
    return this.overviewService.getProjectOverview(spaceId);
  }
}

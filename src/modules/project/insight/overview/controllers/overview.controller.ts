import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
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
  @ApiResponse({ status: 200, description: 'Project overview payload' })
  getProjectOverview(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<ProjectOverview> {
    return this.overviewService.getProjectOverview(spaceId);
  }
}

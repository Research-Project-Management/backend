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
  ProjectAccessGuard,
  ProjectRoles,
} from '@/modules/project/project/access';
import { OverviewService } from '../overview.service';
import type { ProjectOverview } from '../types/overview.types';

@ApiTags('Project Overview')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
@ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
@Controller('api/v1/projects/:projectId/overview')
export class OverviewController {
  constructor(private readonly overviewService: OverviewService) {}

  @Get()
  @ApiOperation({
    summary:
      'Get project charter, latest status update, contributors, and recent assets',
  })
  @ApiResponse({ status: 200, description: 'Project overview payload' })
  getProjectOverview(
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ProjectOverview> {
    return this.overviewService.getProjectOverview(projectId);
  }
}

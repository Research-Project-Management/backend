import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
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
import {
  GetBreakdownQueryDto,
  GetReportQueryDto,
  GetThroughputQueryDto,
} from '../dto/analytics.dto';
import { AnalyticsService } from '../services/analytics.service';
import type {
  ProjectAnalyticsBreakdown,
  ProjectAnalyticsSummary,
  ProjectThroughputSeries,
  WeeklyProgressReport,
} from '../types/analytics.types';

@ApiTags('Project Analytics')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
@ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
@Controller('api/v1/projects/:projectId/analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('summary')
  @ApiOperation({
    summary:
      'Get cross-entity research project health, assets, milestones, and attention items',
  })
  @ApiResponse({ status: 200, description: 'Project research analytics summary' })
  getSummary(
    @Param('projectId') projectId: string,
  ): Promise<ProjectAnalyticsSummary> {
    return this.analyticsService.getSummary(projectId);
  }

  @Get('throughput')
  @ApiOperation({
    summary: 'Get created vs completed work item throughput time-series',
  })
  @ApiResponse({ status: 200, description: 'Throughput time-series data' })
  getThroughput(
    @Param('projectId') projectId: string,
    @Query() query: GetThroughputQueryDto,
  ): Promise<ProjectThroughputSeries> {
    return this.analyticsService.getThroughput(
      projectId,
      query.range ?? '30d',
      query.granularity,
    );
  }

  @Get('breakdown')
  @ApiOperation({
    summary:
      'Get researcher contribution matrix (tasks, pages, library notes) and distribution',
  })
  @ApiResponse({ status: 200, description: 'Project analytics breakdown' })
  getBreakdown(
    @Param('projectId') projectId: string,
    @Query() query: GetBreakdownQueryDto,
  ): Promise<ProjectAnalyticsBreakdown> {
    return this.analyticsService.getBreakdown(projectId, query.milestoneId);
  }

  @Get('report')
  @ApiOperation({
    summary: 'Generate Markdown weekly progress report for lab meetings',
  })
  @ApiResponse({ status: 200, description: 'Markdown weekly progress report' })
  getWeeklyReport(
    @Param('projectId') projectId: string,
    @Query() query: GetReportQueryDto,
  ): Promise<WeeklyProgressReport> {
    return this.analyticsService.getWeeklyReport(projectId, query.days ?? 7);
  }
}

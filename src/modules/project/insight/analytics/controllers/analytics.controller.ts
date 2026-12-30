import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import {
  GetBreakdownQueryDto,
  GetReportQueryDto,
  GetThroughputQueryDto,
} from '../dto/analytics.dto';
import {
  ProjectAnalyticsBreakdownResponseDto,
  ProjectAnalyticsSummaryResponseDto,
  ProjectThroughputSeriesResponseDto,
  WeeklyProgressReportResponseDto,
} from '../dto/analytics-response.dto';
import { AnalyticsService } from '../services/analytics.service';
import type {
  ProjectAnalyticsBreakdown,
  ProjectAnalyticsSummary,
  ProjectThroughputSeries,
  WeeklyProgressReport,
} from '../types/analytics.types';

@ApiTags('Project Analytics')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.PROJECT_READ)
@Controller('api/v1/spaces/:spaceId/analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('summary')
  @ApiOperation({
    summary:
      'Get cross-entity research project health, assets, milestones, and attention items',
  })
  @ApiEnvelopeResponse(ProjectAnalyticsSummaryResponseDto, {
    description: 'Project research analytics summary',
  })
  getSummary(
    @ResolvedSpace() spaceId: string,
  ): Promise<ProjectAnalyticsSummary> {
    return this.analyticsService.getSummary(spaceId);
  }

  @Get('throughput')
  @ApiOperation({
    summary: 'Get created vs completed work item throughput time-series',
  })
  @ApiEnvelopeResponse(ProjectThroughputSeriesResponseDto, {
    description: 'Throughput time-series data',
  })
  getThroughput(
    @ResolvedSpace() spaceId: string,
    @Query() query: GetThroughputQueryDto,
  ): Promise<ProjectThroughputSeries> {
    return this.analyticsService.getThroughput(
      spaceId,
      query.range ?? '30d',
      query.granularity,
    );
  }

  @Get('breakdown')
  @ApiOperation({
    summary:
      'Get researcher contribution matrix (tasks, pages, library notes) and distribution',
  })
  @ApiEnvelopeResponse(ProjectAnalyticsBreakdownResponseDto, {
    description: 'Project analytics breakdown',
  })
  getBreakdown(
    @ResolvedSpace() spaceId: string,
    @Query() query: GetBreakdownQueryDto,
  ): Promise<ProjectAnalyticsBreakdown> {
    return this.analyticsService.getBreakdown(spaceId, query.milestoneId);
  }

  @Get('report')
  @ApiOperation({
    summary: 'Generate Markdown weekly progress report for lab meetings',
  })
  @ApiEnvelopeResponse(WeeklyProgressReportResponseDto, {
    description: 'Markdown weekly progress report',
  })
  getWeeklyReport(
    @ResolvedSpace() spaceId: string,
    @Query() query: GetReportQueryDto,
  ): Promise<WeeklyProgressReport> {
    return this.analyticsService.getWeeklyReport(spaceId, query.days ?? 7);
  }
}

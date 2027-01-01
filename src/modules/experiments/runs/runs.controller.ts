import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from '../core/access.service';
import {
  buildListRunsQuery,
  ListRunsQueryDto,
  parseOptionalIntQuery,
  parseOptionalUuidQuery,
} from './runs-query.dto';
import { AnalyticsService } from './analytics.service';
import {
  AppendLogsDto,
  AppendMetricsDto,
  BatchMetricsMatrixDto,
  CompareRunsDto,
  CreateRunDto,
  ExportFigureDto,
  ExportLatexDto,
  RunsImpactDto,
  SyncFigureToPageDto,
  SyncLatexToPageDto,
  UpdateRunDto,
  normalizeLatexFormatStyle,
} from './run.dto';
import {
  CompareRunsResponseDto,
  BatchRunMetricsMatrixResponseDto,
  ExportRunFigureResponseDto,
  ExportRunLatexResponseDto,
  ExperimentPageSyncResponseDto,
  SyncFigureToPageResponseDto,
  SyncLatexToPageResponseDto,
} from './runs-analytics-response.dto';
import {
  AppendCountResponseDto,
  EmptyRunTrashResponseDto,
  ExperimentRunListResponseDto,
  ExperimentRunResponseDto,
  PermanentDeleteRunResponseDto,
  RunFacetsResponseDto,
  RunImpactResponseDto,
  RunLogEntryResponseDto,
  RunMetricPointResponseDto,
  SoftDeleteRunResponseDto,
} from './runs-response.dto';
import { RunService } from './run.service';

@ApiTags('Experiment Runs')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-runs')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class RunsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly runService: RunService,
    private readonly analyticsService: AnalyticsService,
  ) {}

  private resolveSpace(
    userId: string,
    spaceId: string,
    mode: 'read' | 'write',
  ): Promise<string> {
    return this.access.resolveSpaceAccess(userId, spaceId, mode);
  }

  @Get()
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'List experiment runs with filters and health' })
  @ApiEnvelopeResponse(ExperimentRunListResponseDto)
  async list(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query() rawQuery: ListRunsQueryDto,
  ) {
    const query = buildListRunsQuery({ ...rawQuery, spaceId: '' });
    query.spaceId = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.list(query);
  }

  @Get('facets')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Get facets and filter counts for experiment runs' })
  @ApiEnvelopeResponse(RunFacetsResponseDto)
  async getFacets(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
  ) {
    const cleanExpId = parseOptionalUuidQuery(experimentId, 'experimentId');
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.getFacets(resolved, cleanExpId);
  }

  @Post('impact')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Estimate deletion impact for runs' })
  @ApiEnvelopeResponse(RunImpactResponseDto, { status: HttpStatus.CREATED })
  async checkImpact(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: RunsImpactDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.getImpact(resolved, dto.runIds);
  }

  @Delete('trash')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiOperation({ summary: 'Permanently delete all trashed non-frozen runs' })
  @ApiEnvelopeResponse(EmptyRunTrashResponseDto)
  async emptyTrash(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.emptyTrash(resolved);
  }

  @Post('compare')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Compare multiple experiment runs' })
  @ApiEnvelopeResponse(CompareRunsResponseDto, { status: HttpStatus.CREATED })
  async compare(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CompareRunsDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.analyticsService.compare(resolved, dto.runIds, {
      baselineRunId: dto.baselineRunId,
      metricDirections: dto.metricDirections,
      objectiveKeys: dto.objectiveKeys,
    });
  }

  @Post('metrics-matrix')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Build aligned multi-run metrics matrix' })
  @ApiEnvelopeResponse(BatchRunMetricsMatrixResponseDto, {
    status: HttpStatus.CREATED,
  })
  async metricsMatrix(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: BatchMetricsMatrixDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.getMetricsMatrix(
      resolved,
      dto.runIds,
      dto.keys,
      dto.maxPoints,
    );
  }

  @Post('export-latex')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Export experiment runs as LaTeX table' })
  @ApiEnvelopeResponse(ExportRunLatexResponseDto, {
    status: HttpStatus.CREATED,
  })
  async exportLatex(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: ExportLatexDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.analyticsService.exportLatex(resolved, dto.runIds, {
      style: normalizeLatexFormatStyle(dto.style),
      metricKeys: dto.metricKeys,
      caption: dto.caption,
      label: dto.label,
      highlightBest: dto.highlightBest,
      groupBySeed: dto.groupBySeed,
      useSiunitx: dto.useSiunitx,
      includeSignificance: dto.includeSignificance,
      metricDirections: dto.metricDirections,
    });
  }

  @Post('sync-to-page')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiOperation({ summary: 'Sync generated LaTeX table to a page document' })
  @ApiEnvelopeResponse(SyncLatexToPageResponseDto, {
    status: HttpStatus.CREATED,
  })
  async syncToPage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncLatexToPageDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.analyticsService.syncLatexToPage(
      resolved,
      userId,
      dto.pageId,
      dto.runIds,
      {
        style: normalizeLatexFormatStyle(dto.style),
        metricKeys: dto.metricKeys,
        caption: dto.caption,
        label: dto.label,
        highlightBest: dto.highlightBest,
        groupBySeed: dto.groupBySeed,
        useSiunitx: dto.useSiunitx,
        includeSignificance: dto.includeSignificance,
        metricDirections: dto.metricDirections,
        targetPath: dto.targetFilePath ?? dto.targetPath,
      },
    );
  }

  @Post('export-figure')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Export runs curve as PGFPlots or SVG figure' })
  @ApiEnvelopeResponse(ExportRunFigureResponseDto, {
    status: HttpStatus.CREATED,
  })
  async exportFigure(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: ExportFigureDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.analyticsService.exportFigure(resolved, dto.runIds, {
      metricKey: dto.metricKey,
      format: dto.format,
      caption: dto.caption,
      label: dto.label,
      xLabel: dto.xLabel,
      yLabel: dto.yLabel,
      groupBySeed: dto.groupBySeed,
      maxPoints: dto.maxPoints,
    });
  }

  @Post('sync-figure-to-page')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiOperation({
    summary: 'Sync generated figure artifact to a page document',
  })
  @ApiEnvelopeResponse(SyncFigureToPageResponseDto, {
    status: HttpStatus.CREATED,
  })
  async syncFigureToPage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncFigureToPageDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.analyticsService.syncFigureToPage(
      resolved,
      userId,
      dto.pageId,
      dto.runIds,
      {
        metricKey: dto.metricKey,
        format: dto.format,
        caption: dto.caption,
        label: dto.label,
        xLabel: dto.xLabel,
        yLabel: dto.yLabel,
        groupBySeed: dto.groupBySeed,
        maxPoints: dto.maxPoints,
        targetPath: dto.targetFilePath ?? dto.targetPath,
      },
    );
  }

  @Get('page-syncs')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({
    summary: 'List synced experiment-to-page artifacts with drift check',
  })
  @ApiEnvelopeResponse(ExperimentPageSyncResponseDto, { isArray: true })
  async listPageSyncs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('pageId') pageId?: string,
    @Query('experimentId') experimentId?: string,
    @Query('runId') runId?: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.analyticsService.listPageSyncs(resolved, {
      pageId: pageId?.trim() || undefined,
      experimentId: experimentId?.trim() || undefined,
      runId: runId?.trim() || undefined,
    });
  }

  @Get(':id')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'Get single experiment run details' })
  @ApiEnvelopeResponse(ExperimentRunResponseDto)
  async getById(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.getById(resolved, id);
  }

  @Post()
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiOperation({ summary: 'Create a new experiment run' })
  @ApiEnvelopeResponse(ExperimentRunResponseDto, { status: HttpStatus.CREATED })
  async create(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateRunDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.create({ ...dto, spaceId: resolved, userId });
  }

  @Patch(':id')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiOperation({ summary: 'Update an experiment run' })
  @ApiEnvelopeResponse(ExperimentRunResponseDto)
  async update(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: UpdateRunDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.update(resolved, id, dto, userId);
  }

  @Delete(':id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiOperation({ summary: 'Soft-delete an experiment run' })
  @ApiEnvelopeResponse(SoftDeleteRunResponseDto)
  async remove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.softDelete(resolved, id);
  }

  @Post(':id/restore')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiOperation({ summary: 'Restore a soft-deleted experiment run' })
  @ApiEnvelopeResponse(ExperimentRunResponseDto, { status: HttpStatus.CREATED })
  async restore(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.restore(resolved, id);
  }

  @Post(':id/clone')
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiOperation({ summary: 'Clone an experiment run' })
  @ApiEnvelopeResponse(ExperimentRunResponseDto, { status: HttpStatus.CREATED })
  async cloneRun(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.cloneRun(resolved, userId, id);
  }

  @Delete(':id/permanent')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiOperation({ summary: 'Permanently delete a trashed experiment run' })
  @ApiEnvelopeResponse(PermanentDeleteRunResponseDto)
  async hardRemove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.hardDelete(resolved, id);
  }

  @Get(':id/metrics')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'List downsampled time-series metrics for a run' })
  @ApiEnvelopeResponse(RunMetricPointResponseDto, { isArray: true })
  async listMetrics(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('key') key?: string,
    @Query('maxPoints') maxPoints?: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    const parsedMax = parseOptionalIntQuery(maxPoints, 'maxPoints');
    return this.runService.listMetrics(
      resolved,
      id,
      key,
      parsedMax !== undefined ? parsedMax : 500,
    );
  }

  @Post(':id/metrics')
  @RequirePermission(Permission.EXPERIMENT_RUN)
  @ApiOperation({ summary: 'Append metric points to a run' })
  @ApiEnvelopeResponse(AppendCountResponseDto, { status: HttpStatus.CREATED })
  async appendMetrics(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AppendMetricsDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.appendMetrics(resolved, id, dto.points);
  }

  @Get(':id/logs')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiOperation({ summary: 'List logs for an experiment run' })
  @ApiEnvelopeResponse(RunLogEntryResponseDto, { isArray: true })
  async listLogs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('level') level?: string,
    @Query('search') search?: string,
    @Query('afterId') afterId?: string,
    @Query('afterSeq') afterSeq?: string,
    @Query('limit') limit?: string,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'read');
    return this.runService.listLogs(resolved, id, {
      level: level?.trim() || undefined,
      search: search?.trim() || undefined,
      afterId: afterId?.trim() || undefined,
      afterSeq: parseOptionalIntQuery(afterSeq, 'afterSeq'),
      limit: parseOptionalIntQuery(limit, 'limit'),
    });
  }

  @Post(':id/logs')
  @RequirePermission(Permission.EXPERIMENT_RUN)
  @ApiOperation({ summary: 'Append log entries to an experiment run' })
  @ApiEnvelopeResponse(AppendCountResponseDto, { status: HttpStatus.CREATED })
  async appendLogs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AppendLogsDto,
  ) {
    const resolved = await this.resolveSpace(userId, spaceId, 'write');
    return this.runService.appendLogs(resolved, id, dto.entries);
  }
}

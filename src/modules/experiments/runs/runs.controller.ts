import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { RunStatus } from '@prisma/client';
import { isUUID } from 'class-validator';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from '../core/access.service';

const INT4_MAX = 2_147_483_647;

function parseOptionalIntQuery(
  raw: string | undefined,
  field: string,
): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > INT4_MAX) {
    throw new BadRequestException(
      `Query param "${field}" must be a non-negative 32-bit integer`,
    );
  }
  return num;
}

function parseOptionalUuidQuery(
  raw: string | undefined,
  field: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (!isUUID(trimmed)) {
    throw new BadRequestException(
      `Query param "${field}" must be a valid UUID`,
    );
  }
  return trimmed;
}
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
} from './run.dto';
import {
  RUN_STATUSES,
  type ListRunsQuery,
  type RunSortField,
  type SortDirection,
} from '../core/types/experiments.type';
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

  @Get()
  @RequirePermission(Permission.EXPERIMENT_READ)
  async list(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
    @Query('sweepId') sweepId?: string,
    @Query('status') status?: RunStatus,
    @Query('device') device?: string,
    @Query('tag') tag?: string,
    @Query('search') search?: string,
    @Query('stalled') stalled?: string,
    @Query('starred') starred?: string,
    @Query('baseline') baseline?: string,
    @Query('sota') sota?: string,
    @Query('benchmarks') benchmarks?: string,
    @Query('trashed') trashed?: string,
    @Query('filterExpr') filterExpr?: string,
    @Query('distributedGroup') distributedGroup?: string,
    @Query('collapseDdp') collapseDdp?: string,
    @Query('benchmarkName') benchmarkName?: string,
    @Query('sortBy') sortBy?: RunSortField,
    @Query('sortDir') sortDir?: SortDirection,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const cleanStatus = status
      ? (RUN_STATUSES as readonly string[]).includes(status)
        ? status
        : (() => {
            throw new BadRequestException(`Invalid run status "${status}"`);
          })()
      : undefined;
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    const query: ListRunsQuery = {
      spaceId: resolved,
      experimentId: parseOptionalUuidQuery(experimentId, 'experimentId'),
      sweepId: parseOptionalUuidQuery(sweepId, 'sweepId'),
      status: cleanStatus,
      device: device?.trim() || undefined,
      tag: tag?.trim() || undefined,
      search: search?.trim() || undefined,
      filterExpr: filterExpr?.trim() || undefined,
      distributedGroup: distributedGroup?.trim() || undefined,
      collapseDdp: collapseDdp === 'true',
      benchmarkName: benchmarkName?.trim() || undefined,
      isStalled: stalled === 'true',
      onlyStarred: starred === 'true',
      onlyBaseline: baseline === 'true',
      onlySota: sota === 'true',
      onlyBenchmarks: benchmarks === 'true',
      onlyTrashed: trashed === 'true',
      sortBy,
      sortDir,
      limit: parseOptionalIntQuery(limit, 'limit'),
      offset: parseOptionalIntQuery(offset, 'offset'),
    };
    return this.runService.list(query);
  }

  @Get('facets')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async getFacets(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
  ) {
    const cleanExpId = parseOptionalUuidQuery(experimentId, 'experimentId');
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.getFacets(resolved, cleanExpId);
  }

  @Post('impact')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async checkImpact(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: RunsImpactDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.getImpact(resolved, dto.runIds);
  }

  @Delete('trash')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  async emptyTrash(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.emptyTrash(resolved);
  }

  @Post('compare')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async compare(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CompareRunsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.analyticsService.compare(resolved, dto.runIds, {
      baselineRunId: dto.baselineRunId,
      metricDirections: dto.metricDirections,
      objectiveKeys: dto.objectiveKeys,
    });
  }

  @Post('metrics-matrix')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async metricsMatrix(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: BatchMetricsMatrixDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.getMetricsMatrix(
      resolved,
      dto.runIds,
      dto.keys,
      dto.maxPoints,
    );
  }

  @Post('export-latex')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async exportLatex(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: ExportLatexDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.analyticsService.exportLatex(resolved, dto.runIds, {
      style: dto.style ?? 'booktabs',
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
  async syncToPage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncLatexToPageDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.analyticsService.syncLatexToPage(
      resolved,
      userId,
      dto.pageId,
      dto.runIds,
      {
        style: dto.style ?? 'booktabs',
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
  async exportFigure(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: ExportFigureDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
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
  async syncFigureToPage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncFigureToPageDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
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
  async listPageSyncs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('pageId') pageId?: string,
    @Query('experimentId') experimentId?: string,
    @Query('runId') runId?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.analyticsService.listPageSyncs(resolved, {
      pageId: pageId?.trim() || undefined,
      experimentId: experimentId?.trim() || undefined,
      runId: runId?.trim() || undefined,
    });
  }

  @Get(':id')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async getById(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.getById(resolved, id);
  }

  @Post()
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  async create(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateRunDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.create({ ...dto, spaceId: resolved, userId });
  }

  @Patch(':id')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  async update(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: UpdateRunDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.update(resolved, id, dto);
  }

  @Delete(':id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  async remove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.softDelete(resolved, id);
  }

  @Post(':id/restore')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  async restore(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.restore(resolved, id);
  }

  @Post(':id/clone')
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  async cloneRun(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.cloneRun(resolved, userId, id);
  }

  @Delete(':id/permanent')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  async hardRemove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.hardDelete(resolved, id);
  }

  @Get(':id/metrics')
  @RequirePermission(Permission.EXPERIMENT_READ)
  async listMetrics(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('key') key?: string,
    @Query('maxPoints') maxPoints?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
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
  async appendMetrics(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AppendMetricsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.appendMetrics(resolved, id, dto.points);
  }

  @Get(':id/logs')
  @RequirePermission(Permission.EXPERIMENT_READ)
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
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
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
  async appendLogs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AppendLogsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.appendLogs(resolved, id, dto.entries);
  }
}

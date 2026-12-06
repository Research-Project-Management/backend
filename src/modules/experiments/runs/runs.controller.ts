import {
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
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import { ExperimentsAccessService } from '../core/access.service';
import { AnalyticsService } from './analytics.service';
import {
  AppendLogsDto,
  AppendMetricsDto,
  BatchMetricsMatrixDto,
  CompareRunsDto,
  CreateRunDto,
  ExportLatexDto,
  UpdateRunDto,
} from './run.dto';
import { RunService } from './run.service';

@ApiTags('Experiment Runs')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-runs')
@UseGuards(JwtAuthGuard)
export class RunsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly runService: RunService,
    private readonly analyticsService: AnalyticsService,
  ) {}

  @Get()
  async list(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
    @Query('sweepId') sweepId?: string,
    @Query('status') status?: RunStatus,
    @Query('search') search?: string,
    @Query('starred') starred?: string,
    @Query('trashed') trashed?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.list({
      spaceId: resolved,
      experimentId,
      sweepId,
      status,
      search: search?.trim() || undefined,
      onlyStarred: starred === 'true',
      onlyTrashed: trashed === 'true',
      limit: limit ? Number(limit) : undefined,
      offset: offset ? Number(offset) : undefined,
    });
  }

  @Post('compare')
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
      metricDirections: dto.metricDirections,
      objectiveKeys: dto.objectiveKeys,
    });
  }

  @Post('metrics-matrix')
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
      metricDirections: dto.metricDirections,
    });
  }

  @Get(':id')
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

  @Delete(':id/permanent')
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
    const parsedMax = maxPoints ? Number(maxPoints) : undefined;
    return this.runService.listMetrics(
      resolved,
      id,
      key,
      parsedMax && Number.isFinite(parsedMax) ? parsedMax : 500,
    );
  }

  @Post(':id/metrics')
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
  async listLogs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('limit') limit?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.runService.listLogs(
      resolved,
      id,
      limit ? Number(limit) : undefined,
    );
  }

  @Post(':id/logs')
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

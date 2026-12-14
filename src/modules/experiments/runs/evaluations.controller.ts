import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import { ExperimentsAccessService } from '../core/access.service';
import {
  AppendEvaluationsDto,
  CompareEvalSamplesDto,
  ExportLatexMacrosDto,
  FreezeRunDto,
  PowerTostAnalysisDto,
  RliableReportDto,
  SyncAllPageArtifactsDto,
  SyncMacrosToPageDto,
} from './evaluations.dto';
import { EvaluationsService } from './evaluations.service';
import { PageMacrosService } from './page-macros.service';
import { RunService } from './run.service';

@ApiTags('Experiment Evaluations & Diagnostics')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-runs')
@UseGuards(JwtAuthGuard)
export class EvaluationsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly evaluationsService: EvaluationsService,
    private readonly runService: RunService,
    private readonly macrosService: PageMacrosService,
  ) {}

  @Post('export-macros')
  async exportMacros(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: ExportLatexMacrosDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.macrosService.exportMacros(resolved, dto.runIds, {
      metricKeys: dto.metricKeys,
      precision: dto.precision,
    });
  }

  @Post('sync-macros-to-page')
  async syncMacrosToPage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncMacrosToPageDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.macrosService.syncMacrosToPage({
      spaceId: resolved,
      userId,
      pageId: dto.pageId,
      runIds: dto.runIds,
      metricKeys: dto.metricKeys,
      precision: dto.precision,
      targetPath: dto.targetFilePath,
    });
  }

  @Post('sync-all-page-artifacts')
  async syncAllPageArtifacts(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: SyncAllPageArtifactsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.macrosService.syncAllDriftedForPage({
      spaceId: resolved,
      userId,
      pageId: dto.pageId,
    });
  }

  @Post('compare-samples')
  async compareSamples(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CompareEvalSamplesDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.evaluationsService.compareRunSamples({
      spaceId: resolved,
      baselineRunId: dto.baselineRunId,
      candidateRunId: dto.candidateRunId,
      key: dto.key?.trim() || undefined,
      slice: dto.slice?.trim() || undefined,
    });
  }

  @Post('power-tost')
  async analyzePowerAndTost(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: PowerTostAnalysisDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.evaluationsService.analyzePowerAndTost({
      spaceId: resolved,
      runIds: dto.runIds,
      metricKey: dto.metricKey,
      relativeMarginPct: dto.relativeMarginPct,
      targetPower: dto.targetPower,
    });
  }

  @Post('rliable')
  async computeRliable(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: RliableReportDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.evaluationsService.computeRliableReport({
      spaceId: resolved,
      runIds: dto.runIds,
      metricKey: dto.metricKey,
      direction: dto.direction,
      baselineMethod: dto.baselineMethod,
    });
  }

  @Get(':id/evaluations')
  async listEvaluations(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('kind') kind?: string,
    @Query('key') key?: string,
    @Query('step') step?: string,
  ) {
    let parsedStep: number | undefined;
    if (step !== undefined && step !== '') {
      const n = Number(step);
      if (!Number.isInteger(n) || n < 0 || n > 2_147_483_647) {
        throw new BadRequestException(
          'Query param "step" must be a non-negative 32-bit integer',
        );
      }
      parsedStep = n;
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.evaluationsService.listForRun({
      spaceId: resolved,
      runId: id,
      kind: kind?.trim() || undefined,
      key: key?.trim() || undefined,
      step: parsedStep,
    });
  }

  @Post(':id/evaluations')
  async appendEvaluations(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AppendEvaluationsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.evaluationsService.appendEvaluations(resolved, id, dto.entries);
  }

  @Post(':id/freeze')
  async freezeRun(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: FreezeRunDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.runService.freezeRun(resolved, id, dto.reason, userId);
  }
}

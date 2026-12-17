import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from '../core/access.service';
import {
  AppendEvaluationsResponseDto,
  CompareEvalSamplesResponseDto,
  ExportLatexMacrosResponseDto,
  FrozenRunResponseDto,
  ListEvaluationsResponseDto,
  PowerTostAnalysisResponseDto,
  RliableReportResponseDto,
  SyncAllPageArtifactsResponseDto,
  SyncMacrosToPageResponseDto,
} from './evaluations-response.dto';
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
@UseGuards(JwtAuthGuard, AuthzGuard)
export class EvaluationsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly evaluationsService: EvaluationsService,
    private readonly runService: RunService,
    private readonly macrosService: PageMacrosService,
  ) {}

  @Post('export-macros')
  @ApiEnvelopeResponse(ExportLatexMacrosResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_READ)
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
  @ApiEnvelopeResponse(SyncMacrosToPageResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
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
  @ApiEnvelopeResponse(SyncAllPageArtifactsResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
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
  @ApiEnvelopeResponse(CompareEvalSamplesResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_READ)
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
  @ApiEnvelopeResponse(PowerTostAnalysisResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_READ)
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
  @ApiEnvelopeResponse(RliableReportResponseDto, { status: HttpStatus.CREATED })
  @RequirePermission(Permission.EXPERIMENT_READ)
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
  @ApiEnvelopeResponse(ListEvaluationsResponseDto)
  @RequirePermission(Permission.EXPERIMENT_READ)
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
  @ApiEnvelopeResponse(AppendEvaluationsResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_RUN)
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
  @ApiEnvelopeResponse(FrozenRunResponseDto, { status: HttpStatus.CREATED })
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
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

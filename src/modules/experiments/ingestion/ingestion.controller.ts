import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Headers,
  Optional,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiEnvelopeResponse, BypassEnvelope } from '@/core';
import { resolvePublicUrl } from '@/core/utils/public-urls';
import {
  extractMultipartSingleFile,
  MAX_DIRECT_UPLOAD_BYTES,
} from '@/modules/files/controllers/http.helper';
import { AttestCapsuleDto } from '../governance/governance.dto';
import { AppendEvaluationsDto } from '../runs/evaluations.dto';
import { AppendLogsDto, AppendMetricsDto, CreateRunDto } from '../runs/run.dto';
import {
  AskSweepTrialDto,
  BatchIngestRunDto,
  FinishIngestRunDto,
  IngestCompleteArtifactDto,
  IngestPresignArtifactDto,
} from './ingestion.dto';
import {
  IngestArtifactResponseDto,
  IngestBatchResponseDto,
  IngestCapsuleAttestationResponseDto,
  IngestCountResponseDto,
  IngestHeartbeatResponseDto,
  IngestPresignResponseDto,
  IngestRunResponseDto,
  IngestSweepTrialResponseDto,
} from './ingestion-response.dto';
import { IngestionService } from './ingestion.service';

@ApiTags('Experiment Ingestion (SDK)')
@Controller('api/v1/experiments/ingest')
export class IngestionController {
  constructor(
    private readonly ingestion: IngestionService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Get('sdk/:filename')
  @BypassEnvelope()
  @ApiOkResponse({ description: 'SDK source (plain text / zip)' })
  downloadSdkBundle(
    @Param('filename') filename: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    // Never derive the SDK base URL from client-controlled Host headers.
    const baseUrl = resolvePublicUrl(
      'API_URL',
      this.config?.get<string>('API_URL') ?? process.env.API_URL,
    );
    const bundle = this.ingestion.getSdkBundle(filename, baseUrl);
    reply
      .header('Content-Type', bundle.contentType)
      .header(
        'Content-Disposition',
        `attachment; filename="${bundle.filename}"`,
      );
    return bundle.source;
  }

  @Get('connection')
  @ApiOkResponse({ description: 'Validate an experiment ingestion token' })
  async checkConnection(
    @Headers('x-experiment-token') token: string | undefined,
  ) {
    const context = await this.ingestion.authenticateToken(token);
    return { connected: true, spaceId: context.spaceId };
  }

  @Post('runs')
  @ApiEnvelopeResponse(IngestRunResponseDto, { status: HttpStatus.CREATED })
  startRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: CreateRunDto,
  ) {
    return this.ingestion.startRun(token, dto);
  }

  @Post('runs/:runId/heartbeat')
  @ApiEnvelopeResponse(IngestHeartbeatResponseDto, {
    status: HttpStatus.CREATED,
  })
  heartbeatRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
  ) {
    return this.ingestion.heartbeatRun(token, runId);
  }

  @Post('runs/:runId/metrics')
  @ApiEnvelopeResponse(IngestCountResponseDto, { status: HttpStatus.CREATED })
  pushMetrics(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendMetricsDto,
  ) {
    return this.ingestion.pushMetrics(token, runId, dto.points);
  }

  @Post('runs/:runId/logs')
  @ApiEnvelopeResponse(IngestCountResponseDto, { status: HttpStatus.CREATED })
  pushLogs(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendLogsDto,
  ) {
    return this.ingestion.pushLogs(token, runId, dto.entries);
  }

  @Post('runs/:runId/evaluations')
  @ApiEnvelopeResponse(IngestCountResponseDto, { status: HttpStatus.CREATED })
  pushEvaluations(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendEvaluationsDto,
  ) {
    return this.ingestion.pushEvaluations(token, runId, dto.entries);
  }

  @Post('runs/:runId/batch')
  @ApiEnvelopeResponse(IngestBatchResponseDto, { status: HttpStatus.CREATED })
  pushBatch(
    @Headers('x-experiment-token') token: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: BatchIngestRunDto,
  ) {
    return this.ingestion.pushBatch(token, runId, dto, idempotencyKey);
  }

  @Patch('runs/:runId/finish')
  @ApiEnvelopeResponse(IngestRunResponseDto)
  finishRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: FinishIngestRunDto,
  ) {
    return this.ingestion.finishRun(token, runId, dto);
  }

  @Post('sweeps/:sweepId/ask')
  @ApiEnvelopeResponse(IngestSweepTrialResponseDto, {
    status: HttpStatus.CREATED,
  })
  askSweepTrial(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('sweepId') sweepId: string,
    @Body() dto: AskSweepTrialDto,
  ) {
    return this.ingestion.askSweepTrial(token, sweepId, dto);
  }

  @Post('capsules/:capsuleId/attest')
  @ApiEnvelopeResponse(IngestCapsuleAttestationResponseDto, {
    status: HttpStatus.CREATED,
  })
  attestCapsule(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('capsuleId') capsuleId: string,
    @Body() dto: AttestCapsuleDto,
  ) {
    return this.ingestion.attestCapsule(token, capsuleId, dto);
  }

  @Post('artifacts/presign')
  @ApiEnvelopeResponse(IngestPresignResponseDto, { status: HttpStatus.CREATED })
  presignArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: IngestPresignArtifactDto,
  ) {
    return this.ingestion.presignArtifact(token, dto);
  }

  @Post('artifacts/complete')
  @ApiEnvelopeResponse(IngestArtifactResponseDto, {
    status: HttpStatus.CREATED,
  })
  completeArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: IngestCompleteArtifactDto,
  ) {
    return this.ingestion.completeArtifact(token, dto);
  }

  @Post('artifacts/upload')
  @ApiEnvelopeResponse(IngestArtifactResponseDto, {
    status: HttpStatus.CREATED,
  })
  async uploadArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    const ctx = await this.ingestion.authenticateToken(token);
    const parsed = await extractMultipartSingleFile(
      req,
      MAX_DIRECT_UPLOAD_BYTES,
    );
    return this.ingestion.uploadArtifactWithContext(ctx, parsed);
  }
}

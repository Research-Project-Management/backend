import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { BypassEnvelope } from '@/core';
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
import { IngestionService } from './ingestion.service';

@ApiTags('Experiment Ingestion (SDK)')
@Controller('api/v1/experiments/ingest')
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @Get('sdk/:filename')
  @BypassEnvelope()
  downloadSdkBundle(
    @Param('filename') filename: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const rawProto = (req.headers['x-forwarded-proto'] as string)
      ?.split(',')[0]
      ?.trim();
    const proto = rawProto === 'https' ? 'https' : 'http';
    const rawHost = req.headers.host?.trim() ?? '';
    const host = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost)
      ? rawHost
      : 'localhost:3001';
    const bundle = this.ingestion.getSdkBundle(filename, `${proto}://${host}`);
    reply
      .header('Content-Type', bundle.contentType)
      .header(
        'Content-Disposition',
        `attachment; filename="${bundle.filename}"`,
      );
    return bundle.source;
  }

  @Post('runs')
  startRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: CreateRunDto,
  ) {
    return this.ingestion.startRun(token, dto);
  }

  @Post('runs/:runId/heartbeat')
  heartbeatRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
  ) {
    return this.ingestion.heartbeatRun(token, runId);
  }

  @Post('runs/:runId/metrics')
  pushMetrics(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendMetricsDto,
  ) {
    return this.ingestion.pushMetrics(token, runId, dto.points);
  }

  @Post('runs/:runId/logs')
  pushLogs(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendLogsDto,
  ) {
    return this.ingestion.pushLogs(token, runId, dto.entries);
  }

  @Post('runs/:runId/evaluations')
  pushEvaluations(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: AppendEvaluationsDto,
  ) {
    return this.ingestion.pushEvaluations(token, runId, dto.entries);
  }

  @Post('runs/:runId/batch')
  pushBatch(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: BatchIngestRunDto,
  ) {
    return this.ingestion.pushBatch(token, runId, dto);
  }

  @Patch('runs/:runId/finish')
  finishRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('runId') runId: string,
    @Body() dto: FinishIngestRunDto,
  ) {
    return this.ingestion.finishRun(token, runId, dto);
  }

  @Post('sweeps/:sweepId/ask')
  askSweepTrial(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('sweepId') sweepId: string,
    @Body() dto: AskSweepTrialDto,
  ) {
    return this.ingestion.askSweepTrial(token, sweepId, dto);
  }

  @Post('capsules/:capsuleId/attest')
  attestCapsule(
    @Headers('x-experiment-token') token: string | undefined,
    @Param('capsuleId') capsuleId: string,
    @Body() dto: AttestCapsuleDto,
  ) {
    return this.ingestion.attestCapsule(token, capsuleId, dto);
  }

  @Post('artifacts/presign')
  presignArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: IngestPresignArtifactDto,
  ) {
    return this.ingestion.presignArtifact(token, dto);
  }

  @Post('artifacts/complete')
  completeArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: IngestCompleteArtifactDto,
  ) {
    return this.ingestion.completeArtifact(token, dto);
  }

  @Post('artifacts/upload')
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

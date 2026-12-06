import {
  Body,
  Controller,
  Headers,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import {
  extractMultipartSingleFile,
  MAX_DIRECT_UPLOAD_BYTES,
} from '@/modules/files/controllers/http.helper';
import { AppendLogsDto, AppendMetricsDto, CreateRunDto } from '../runs/run.dto';
import { BatchIngestRunDto, FinishIngestRunDto } from './ingestion.dto';
import { IngestionService } from './ingestion.service';

@ApiTags('Experiment Ingestion (SDK)')
@Controller('api/v1/experiments/ingest')
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @Post('runs')
  startRun(
    @Headers('x-experiment-token') token: string | undefined,
    @Body() dto: CreateRunDto,
  ) {
    return this.ingestion.startRun(token, dto);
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

  @Post('artifacts/upload')
  async uploadArtifact(
    @Headers('x-experiment-token') token: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    const parsed = await extractMultipartSingleFile(
      req,
      MAX_DIRECT_UPLOAD_BYTES,
    );
    return this.ingestion.uploadArtifact(token, parsed);
  }
}

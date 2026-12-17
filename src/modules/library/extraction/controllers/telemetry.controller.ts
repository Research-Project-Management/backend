import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  UseGuards,
  HttpStatus,
  HttpCode,
  Optional,
  Req,
  BadRequestException,
  PayloadTooLargeException,
  Inject,
} from '@nestjs/common';
import { FastifyRequest } from 'fastify';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiBody } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  ExtractionTelemetryResponseDto,
  BenchmarkExtractionResponseDto,
} from '@/modules/library/extraction/dto/extraction-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { BenchmarkPayloadDto } from '@/modules/library/extraction/dto/attachments.dto';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';
import {
  normalizeProjectSpaceId,
  EXTRACTION_FACADE,
  IExtractionFacade,
  getProp,
  getStringField,
  isAsyncIterable,
  isRecord,
} from '@/modules/library/core';

// Services

const MAX_BENCHMARK_PDF_BYTES = 50 * 1024 * 1024; // 50 MB

@ApiTags('Library Extraction Telemetry')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AuthzGuard)
@Controller('api/v1/spaces/:spaceId/library/extraction')
export class ExtractionTelemetryController {
  constructor(
    @Inject(EXTRACTION_FACADE)
    private readonly extractionFacade: IExtractionFacade,
    @Optional() private readonly attachmentsService?: AttachmentsService,
  ) {}

  /**
   * Returns operational telemetry and engine metrics for dashboards.
   */
  @Get('telemetry')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary:
      'Get operational telemetry and in-process extraction engine metrics',
  })
  @ApiEnvelopeResponse(ExtractionTelemetryResponseDto)
  async getTelemetry(
    @CurrentUser('id') userId?: string,
    @Param('spaceId') spaceId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(spaceId);
    const attachmentStatusCounts = this.attachmentsService
      ? await this.attachmentsService.getExtractionStatusBreakdown(
          userId || effectiveProjectId
            ? { userId, projectId: effectiveProjectId }
            : undefined,
        )
      : {};
    const totalAttachments = Object.values(attachmentStatusCounts).reduce(
      (sum, count) => sum + count,
      0,
    );

    return {
      status: 'UP',
      architecture: 'Zero-Docker In-Process Academic Extraction Engine',
      version: '1.0.0',
      flags: {
        enabled: true,
        zeroDocker: true,
        fallbackMode: 'in-process-heuristics',
        pipelineMode: 'deterministic-heuristic-pipeline',
      },
      metrics: {
        latencyTarget: '< 20ms',
        supportedFormats: ['PDF', 'XMP', 'BibTeX', 'RIS'],
        cascades: ['XMP', 'REGEX', 'LAYOUT'],
        attachments: {
          total: totalAttachments,
          byStatus: attachmentStatusCounts,
        },
      },
    };
  }

  /**
   * Benchmarks in-process academic extraction against a raw PDF stream or base64 payload.
   * Measures precise execution latency in milliseconds and evaluates the Quality Gate.
   */
  @Post('benchmark')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Benchmark in-process academic metadata extraction against PDF buffer',
  })
  @ApiBody({
    description: 'Multipart file upload or JSON payload containing base64Pdf',
    required: false,
  })
  @ApiEnvelopeResponse(BenchmarkExtractionResponseDto)
  async benchmarkExtraction(
    @Req() req: FastifyRequest,
    @Body() body?: BenchmarkPayloadDto,
  ) {
    let buffer: Buffer | undefined;
    let filename = body?.filename || 'benchmark.pdf';

    // 1. Try reading base64 from JSON payload
    if (body?.base64Pdf && typeof body.base64Pdf === 'string') {
      const cleanBase64 = body.base64Pdf.replace(
        /^data:application\/pdf;base64,/,
        '',
      );
      if (cleanBase64.length > Math.ceil((MAX_BENCHMARK_PDF_BYTES * 4) / 3)) {
        throw new PayloadTooLargeException(
          'Benchmark PDF payload exceeds the 50MB size limit',
        );
      }
      buffer = Buffer.from(cleanBase64, 'base64');
    }

    // 2. Try reading multipart stream if Fastify multipart is available
    const partsFn = getProp(req, 'parts');
    if (!buffer && typeof partsFn === 'function') {
      try {
        const rawParts: unknown = Reflect.apply(partsFn, req, []);
        if (isAsyncIterable(rawParts)) {
          for await (const part of rawParts) {
            if (isRecord(part) && part.type === 'file') {
              filename = getStringField(part, 'filename') || filename;
              const partFile = part.file;
              if (isAsyncIterable(partFile)) {
                const chunks: Buffer[] = [];
                let totalBytes = 0;
                for await (const chunk of partFile) {
                  const buf = Buffer.isBuffer(chunk)
                    ? chunk
                    : chunk instanceof Uint8Array
                      ? Buffer.from(chunk)
                      : Buffer.alloc(0);
                  totalBytes += buf.length;
                  if (totalBytes > MAX_BENCHMARK_PDF_BYTES) {
                    throw new PayloadTooLargeException(
                      'Benchmark PDF payload exceeds the 50MB size limit',
                    );
                  }
                  chunks.push(buf);
                }
                buffer = Buffer.concat(chunks, totalBytes);
              } else if (typeof part.toBuffer === 'function') {
                const rawBuf: unknown = await Reflect.apply(
                  part.toBuffer,
                  part,
                  [],
                );
                if (Buffer.isBuffer(rawBuf)) {
                  buffer = rawBuf;
                }
              }
            }
          }
        }
      } catch (err: unknown) {
        if (err instanceof PayloadTooLargeException) {
          throw err;
        }
        // Non-multipart request falls through
      }
    }

    if (!buffer || buffer.length === 0) {
      throw new BadRequestException(
        'Please provide a PDF file via multipart upload or base64Pdf JSON field',
      );
    }

    if (buffer.length > MAX_BENCHMARK_PDF_BYTES) {
      throw new PayloadTooLargeException(
        'Benchmark PDF payload exceeds the 50MB size limit',
      );
    }

    const start = performance.now();
    const result = await this.extractionFacade.extractTrustedMetadata(
      buffer,
      filename,
    );
    const latencyMs = performance.now() - start;

    return {
      success: true,
      benchmark: {
        executionLatencyMs: Math.round(latencyMs * 100) / 100,
        engineUsed: result.provenance.engineUsed,
        isSelfSufficient: result.isSelfSufficient,
        qualityScore: result.quality.totalScore,
        breakdown: result.quality,
        missingFields: result.missingFields || [],
      },
      extractedMetadata: result.metadata,
    };
  }
}

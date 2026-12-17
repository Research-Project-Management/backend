export { AttachmentSuccessResponseDto } from './attachments-response.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class StorageUploadResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 'file-uuid' })
  fileId!: string;

  @ApiProperty({ example: 'blob-uuid' })
  blobId!: string;

  @ApiProperty({ example: '/api/v1/files/file-uuid/content' })
  url!: string;

  @ApiProperty({ example: 'user/file.pdf' })
  path!: string;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: 102400 })
  size!: number;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: false })
  isDeduplicated!: boolean;
}

export class PresignUploadResponseDto {
  @ApiProperty({ example: 'https://s3.example/presigned-put' })
  uploadUrl!: string;

  @ApiProperty({ example: 'uploads/tmp/key.pdf' })
  storageKey!: string;

  @ApiProperty({ example: 'file-uuid' })
  fileUuid!: string;

  @ApiProperty({ example: 3600 })
  expiresIn!: number;

  @ApiProperty({ example: false })
  deduplicated!: boolean;

  @ApiPropertyOptional({ example: 'file-uuid' })
  fileId?: string;

  @ApiPropertyOptional({ example: '/api/v1/files/file-uuid/content' })
  url?: string;

  @ApiPropertyOptional({ example: 'paper.pdf' })
  filename?: string;

  @ApiPropertyOptional({ example: 102400 })
  size?: number;

  @ApiPropertyOptional({ example: 'application/pdf' })
  mimeType?: string;
}

export class CompletePresignResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 'file-uuid' })
  id!: string;

  @ApiProperty({ example: 'file-uuid' })
  fileId!: string;

  @ApiProperty({ example: 'blob-uuid' })
  blobId!: string;

  @ApiProperty({ example: '/api/v1/files/file-uuid/content' })
  url!: string;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: 102400 })
  size!: number;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: false })
  isDeduplicated!: boolean;
}

export class InitiateMultipartResponseDto {
  @ApiProperty({ example: 'session-uuid' })
  sessionId!: string;

  @ApiProperty({ example: 's3-upload-id' })
  uploadId!: string;

  @ApiProperty({ example: 5242880 })
  partSize!: number;

  @ApiProperty({ example: 4 })
  totalParts!: number;

  @ApiProperty({ example: false })
  deduplicated!: boolean;

  @ApiPropertyOptional({ example: 'file-uuid' })
  fileId?: string;

  @ApiPropertyOptional({ example: '/api/v1/files/file-uuid/content' })
  url?: string;

  @ApiPropertyOptional({ example: 'paper.pdf' })
  filename?: string;

  @ApiPropertyOptional({ example: 20971520 })
  size?: number;
}

export class MultipartPartUrlResponseDto {
  @ApiProperty({ example: 1 })
  partNumber!: number;

  @ApiProperty({ example: 'https://s3.example/part-1' })
  partUrl!: string;

  @ApiProperty({ example: 'https://s3.example/part-1' })
  uploadUrl!: string;
}

export class MultipartPartUrlItemDto {
  @ApiProperty({ example: 1 })
  partNumber!: number;

  @ApiProperty({ example: 'https://s3.example/part-1' })
  uploadUrl!: string;
}

export class BatchMultipartPartUrlsResponseDto {
  @ApiProperty({ type: [MultipartPartUrlItemDto] })
  parts!: MultipartPartUrlItemDto[];
}

export class CompleteMultipartResponseDto {
  @ApiProperty({ example: 'file-uuid' })
  fileId!: string;

  @ApiProperty({ example: 'blob-uuid' })
  blobId!: string;

  @ApiProperty({ example: '/api/v1/files/file-uuid/content' })
  url!: string;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: 20971520 })
  size!: number;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;
}

export class PresignedDownloadUrlResponseDto {
  @ApiProperty({ example: 'https://s3.example/presigned-get' })
  url!: string;

  @ApiProperty({ example: 3600 })
  expiresIn!: number;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;
}

export class ExtractionTelemetryFlagsDto {
  @ApiProperty({ example: true })
  enabled!: boolean;

  @ApiProperty({ example: true })
  zeroDocker!: boolean;

  @ApiProperty({ example: 'in-process-heuristics' })
  fallbackMode!: string;

  @ApiProperty({ example: 'deterministic-heuristic-pipeline' })
  pipelineMode!: string;
}

export class ExtractionTelemetryAttachmentsDto {
  @ApiProperty({ example: 120 })
  total!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { READY: 115, PENDING: 5 },
  })
  byStatus!: Record<string, number>;
}

export class ExtractionTelemetryMetricsDto {
  @ApiProperty({ example: '< 20ms' })
  latencyTarget!: string;

  @ApiProperty({ type: [String] })
  supportedFormats!: string[];

  @ApiProperty({ type: [String] })
  cascades!: string[];

  @ApiProperty({ type: ExtractionTelemetryAttachmentsDto })
  attachments!: ExtractionTelemetryAttachmentsDto;
}

export class ExtractionTelemetryResponseDto {
  @ApiProperty({ example: 'UP' })
  status!: string;

  @ApiProperty({ example: 'Zero-Docker In-Process Academic Extraction Engine' })
  architecture!: string;

  @ApiProperty({ example: '1.0.0' })
  version!: string;

  @ApiProperty({ type: ExtractionTelemetryFlagsDto })
  flags!: ExtractionTelemetryFlagsDto;

  @ApiProperty({ type: ExtractionTelemetryMetricsDto })
  metrics!: ExtractionTelemetryMetricsDto;
}

export class ExtractionQualityBreakdownDto {
  @ApiProperty({ example: 0.3 })
  titleScore!: number;

  @ApiProperty({ example: 0.25 })
  authorScore!: number;

  @ApiProperty({ example: 0.2 })
  identifierScore!: number;

  @ApiProperty({ example: 0.15 })
  yearScore!: number;

  @ApiProperty({ example: 0.1 })
  venueScore!: number;

  @ApiProperty({ example: 1 })
  totalScore!: number;
}

export class BenchmarkSummaryDto {
  @ApiProperty({ example: 14.25 })
  executionLatencyMs!: number;

  @ApiProperty({ enum: ['XMP', 'REGEX', 'LAYOUT', 'HYBRID'], example: 'XMP' })
  engineUsed!: string;

  @ApiProperty({ example: true })
  isSelfSufficient!: boolean;

  @ApiProperty({ example: 0.95 })
  qualityScore!: number;

  @ApiProperty({ type: ExtractionQualityBreakdownDto })
  breakdown!: ExtractionQualityBreakdownDto;

  @ApiProperty({ type: [String] })
  missingFields!: string[];
}

export class BenchmarkExtractionResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: BenchmarkSummaryDto })
  benchmark!: BenchmarkSummaryDto;

  @ApiProperty({ type: 'object', additionalProperties: true })
  extractedMetadata!: Record<string, unknown>;
}

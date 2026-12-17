import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IngestionReviewCaseResponseDto } from './curation-response.dto';
import { CapturedCreatorDto } from './feeds-response.dto';

export class IngestionAcceptedResponseDto {
  @ApiProperty({ example: 'run-uuid' })
  runId!: string;

  @ApiProperty({
    example: '/api/v1/spaces/user/library/ingestion/runs/run-uuid',
  })
  statusUrl!: string;

  @ApiProperty({ example: '2026-12-16T00:00:00.000Z' })
  acceptedAt!: string;

  @ApiProperty({ example: 'sha256-request-hash' })
  requestHash!: string;

  @ApiProperty({ example: 'PENDING' })
  status!: string;

  @ApiPropertyOptional({ example: 'item-uuid' })
  existingItemId?: string;

  @ApiPropertyOptional({ example: false })
  deduplicated?: boolean;
}

export class IngestionStageResponseDto {
  @ApiProperty({ example: 'stage-uuid' })
  id!: string;

  @ApiProperty({ example: 'run-uuid' })
  ingestionRunId!: string;

  @ApiProperty({ example: 'IDENTIFY' })
  stageName!: string;

  @ApiProperty({ example: 42 })
  durationMs!: number;

  @ApiProperty({ example: true })
  success!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  errorMessage?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  outputSnapshot?: unknown;

  @ApiPropertyOptional({ type: String, nullable: true })
  leaseToken?: string | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  leaseExpiresAt?: Date | null;

  @ApiProperty({ type: Date })
  executedAt!: Date;
}

export class IngestionRunSnapshotResponseDto {
  @ApiProperty({ example: 'run-uuid' })
  id!: string;

  @ApiProperty({ example: 'project-uuid' })
  projectId!: string;

  @ApiPropertyOptional({ example: 'space-uuid' })
  spaceId?: string;

  @ApiProperty({ example: 'doi' })
  sourceType!: string;

  @ApiProperty({ example: 'COMPLETED' })
  status!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  currentStage?: string | null;

  @ApiProperty({ example: 1 })
  totalItems!: number;

  @ApiProperty({ example: 1 })
  processedItems!: number;

  @ApiProperty({ example: 0 })
  failedItems!: number;

  @ApiProperty({ type: Date })
  startedAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  completedAt?: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  lastError?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  errorMessage?: string | null;

  @ApiPropertyOptional({ example: 'COMPLETED' })
  ingestionStatus?: string;

  @ApiPropertyOptional({ example: 'RESOLVED' })
  resolutionStatus?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  itemId?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  item?: Record<string, unknown> | null;

  @ApiProperty({ type: [IngestionStageResponseDto] })
  stages!: IngestionStageResponseDto[];

  @ApiPropertyOptional({ type: [IngestionReviewCaseResponseDto] })
  reviews?: IngestionReviewCaseResponseDto[];

  @ApiProperty({ type: [Object] })
  errors!: unknown[];
}

export class IngestionRunProgressItemDto {
  @ApiProperty({ example: 'Attention Is All You Need' })
  title!: string;

  @ApiPropertyOptional({ example: 'Attention Is All You Need' })
  itemName?: string;

  @ApiProperty({
    enum: ['SUCCEEDED', 'DUPLICATE', 'FAILED', 'BLOCKED'],
    example: 'SUCCEEDED',
  })
  status!: 'SUCCEEDED' | 'DUPLICATE' | 'FAILED' | 'BLOCKED';

  @ApiPropertyOptional({ example: 'item-uuid' })
  itemId?: string;

  @ApiPropertyOptional()
  error?: string;
}

export class IngestionRunProgressResponseDto {
  @ApiProperty({ example: 'run-uuid' })
  runId!: string;

  @ApiProperty({ example: 'project-uuid' })
  projectId!: string;

  @ApiProperty({ example: 'RUNNING' })
  status!: string;

  @ApiPropertyOptional({ example: 'RESOLVE' })
  currentStage?: string;

  @ApiProperty({ example: 5 })
  total!: number;

  @ApiProperty({ example: 3 })
  processed!: number;

  @ApiProperty({ example: 60 })
  percentage!: number;

  @ApiProperty({ example: 3 })
  succeeded!: number;

  @ApiProperty({ example: 0 })
  duplicates!: number;

  @ApiProperty({ example: 0 })
  failed!: number;

  @ApiPropertyOptional({ example: 'Current Paper' })
  currentTitle?: string;

  @ApiProperty({ type: [IngestionRunProgressItemDto] })
  items!: IngestionRunProgressItemDto[];

  @ApiProperty({ example: '2026-12-16T00:00:00.000Z' })
  startedAt!: string;

  @ApiPropertyOptional({ example: '2026-12-16T00:00:05.000Z' })
  completedAt?: string;
}

export class RetryIngestionRunResponseDto {
  @ApiProperty({ example: 'run-uuid' })
  runId!: string;

  @ApiProperty({ example: 'PENDING' })
  status!: string;

  @ApiProperty({ example: 'Ingestion run queued for retry' })
  message!: string;
}

export class IngestionResultResponseDto {
  @ApiProperty({ example: 'run-uuid' })
  runId!: string;

  @ApiProperty({
    enum: ['completed', 'processing', 'failed'],
    example: 'completed',
  })
  status!: string;

  @ApiPropertyOptional({ example: 'item-uuid' })
  itemId?: string;

  @ApiProperty({ type: [String] })
  attachmentIds!: string[];

  @ApiProperty({ example: false })
  deduplicated!: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  item?: unknown;

  @ApiPropertyOptional()
  errorCategory?: string;

  @ApiPropertyOptional()
  errorMessage?: string;
}

export class CapturedUrlResponseDto {
  @ApiProperty({ example: 'Research Paper Title' })
  title!: string;

  @ApiPropertyOptional()
  abstract?: string;

  @ApiPropertyOptional({ type: [CapturedCreatorDto] })
  creators?: CapturedCreatorDto[];

  @ApiPropertyOptional({ type: [String] })
  authors?: string[];

  @ApiPropertyOptional({ example: 2024 })
  year?: number;

  @ApiPropertyOptional({ example: '10.1000/xyz' })
  doi?: string;

  @ApiPropertyOptional({ example: '2401.12345' })
  arxivId?: string;

  @ApiPropertyOptional()
  pmid?: string;

  @ApiPropertyOptional()
  pmcid?: string;

  @ApiProperty({ example: 'https://arxiv.org/abs/2401.12345' })
  url!: string;

  @ApiPropertyOptional()
  publicationTitle?: string;

  @ApiPropertyOptional()
  journal?: string;

  @ApiPropertyOptional()
  publisher?: string;

  @ApiPropertyOptional()
  publicationDate?: string;

  @ApiPropertyOptional({ type: [String] })
  keywords?: string[];

  @ApiProperty({ example: 'journalArticle' })
  itemType!: string;

  @ApiPropertyOptional()
  openAccessPdfUrl?: string;

  @ApiPropertyOptional({ example: 'preview-token-uuid' })
  previewToken?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  extraFields?: Record<string, unknown>;
}

import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ARTIFACT_KINDS,
  ARTIFACT_ROLES,
  ARTIFACT_STAGES,
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactStage,
} from '../core/types/experiments.type';
import { EvaluationEntryDto } from '../runs/evaluations.dto';
import { LogEntryDto, MetricPointDto } from '../runs/run.dto';

export class BatchIngestRunDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MetricPointDto)
  metrics?: MetricPointDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LogEntryDto)
  logs?: LogEntryDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EvaluationEntryDto)
  evaluations?: EvaluationEntryDto[];

  @IsOptional()
  @IsObject()
  hyperparameters?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  summaryMetrics?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  systemMetadata?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class FinishIngestRunDto {
  @IsIn(['completed', 'failed', 'cancelled'])
  status!: 'completed' | 'failed' | 'cancelled';

  @IsOptional()
  @IsObject()
  summaryMetrics?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(0)
  durationMs?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  exitReason?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class AskSweepTrialDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  runName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  device?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  gitBranch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  gitCommit?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class IngestPresignArtifactDto {
  @IsString()
  @MaxLength(255)
  filename!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  mimeType?: string;

  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsIn(ARTIFACT_KINDS)
  kind!: ArtifactKind;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  format?: string;

  @IsOptional()
  @IsIn(ARTIFACT_STAGES)
  stage?: ArtifactStage;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsUUID()
  runId?: string;

  @IsOptional()
  @IsIn(ARTIFACT_ROLES)
  role?: ArtifactRole;
}

export class IngestMultipartPartDto {
  @IsInt()
  @Min(1)
  partNumber!: number;

  @IsString()
  etag!: string;
}

export class IngestCompleteArtifactDto {
  @IsIn(['single', 'multipart'])
  mode!: 'single' | 'multipart';

  @IsOptional()
  @IsString()
  storageKey?: string;

  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IngestMultipartPartDto)
  parts?: IngestMultipartPartDto[];

  @IsString()
  @MaxLength(255)
  filename!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  mimeType?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  sizeBytes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsIn(ARTIFACT_KINDS)
  kind!: ArtifactKind;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  format?: string;

  @IsOptional()
  @IsIn(ARTIFACT_STAGES)
  stage?: ArtifactStage;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsUUID()
  runId?: string;

  @IsOptional()
  @IsIn(ARTIFACT_ROLES)
  role?: ArtifactRole;
}

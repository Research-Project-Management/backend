import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  RUN_STATUSES,
  type MetricDirection,
  type RunStatus,
} from '../core/types/experiments.type';

export class CreateRunDto {
  @IsUUID()
  experimentId!: string;

  @IsOptional()
  @IsUUID()
  sweepId?: string;

  @IsOptional()
  @IsUUID()
  protocolId?: string;

  @IsString()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsIn(RUN_STATUSES)
  status?: RunStatus;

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
  @IsInt()
  @Min(0)
  durationMs?: number;

  @IsOptional()
  @IsObject()
  hyperparameters?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  summaryMetrics?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateRunDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsUUID()
  sweepId?: string | null;

  @IsOptional()
  @IsUUID()
  protocolId?: string | null;

  @IsOptional()
  @IsIn(RUN_STATUSES)
  status?: RunStatus;

  @IsOptional()
  @IsString()
  device?: string | null;

  @IsOptional()
  @IsString()
  gitBranch?: string | null;

  @IsOptional()
  @IsString()
  gitCommit?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  durationMs?: number | null;

  @IsOptional()
  @IsObject()
  hyperparameters?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  summaryMetrics?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  notes?: string | null;

  @IsOptional()
  @IsBoolean()
  isStarred?: boolean;

  @IsOptional()
  @IsBoolean()
  isBaseline?: boolean;

  @IsOptional()
  @IsBoolean()
  isSota?: boolean;
}

export class MetricPointDto {
  @IsString()
  @MaxLength(128)
  key!: string;

  @IsInt()
  step!: number;

  @IsNumber()
  value!: number;
}

export class AppendMetricsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MetricPointDto)
  points!: MetricPointDto[];
}

export class LogEntryDto {
  @IsOptional()
  @IsString()
  @MaxLength(16)
  level?: string;

  @IsString()
  message!: string;
}

export class AppendLogsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LogEntryDto)
  entries!: LogEntryDto[];
}

export class CompareRunsDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsOptional()
  @IsObject()
  metricDirections?: Record<string, MetricDirection>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  objectiveKeys?: string[];
}

export class BatchMetricsMatrixDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keys?: string[];

  @IsOptional()
  @IsInt()
  @Min(10)
  maxPoints?: number;
}

export class ExportLatexDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsArray()
  @IsString({ each: true })
  metricKeys!: string[];

  @IsOptional()
  @IsIn(['booktabs', 'ieee', 'plain'])
  style?: 'booktabs' | 'ieee' | 'plain';

  @IsOptional()
  @IsString()
  caption?: string;

  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsBoolean()
  highlightBest?: boolean;

  @IsOptional()
  @IsObject()
  metricDirections?: Record<string, MetricDirection>;
}

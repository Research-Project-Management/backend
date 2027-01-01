import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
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

/** Normalize legacy export-style values at the HTTP boundary. */
export function normalizeLatexFormatStyle(
  value: unknown,
): 'booktabs' | 'standard' {
  return value === 'booktabs' ? 'booktabs' : 'standard';
}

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
  @IsNotEmpty()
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
  @MaxLength(255)
  gitRepository?: string;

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
  @Max(2_147_483_647)
  durationMs?: number;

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

  @IsOptional()
  @IsString()
  gitDiffPatch?: string;

  @IsOptional()
  @IsString()
  envLockText?: string;

  @IsOptional()
  @IsString()
  cliCommand?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsBoolean()
  isStarred?: boolean;

  @IsOptional()
  @IsBoolean()
  isBaseline?: boolean;

  @IsOptional()
  @IsBoolean()
  isSota?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  distributedGroup?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  worldSize?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  nodeRank?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  benchmarkName?: string;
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
  @MaxLength(255)
  gitRepository?: string | null;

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
  @IsObject()
  systemMetadata?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  gitDiffPatch?: string | null;

  @IsOptional()
  @IsString()
  envLockText?: string | null;

  @IsOptional()
  @IsString()
  cliCommand?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  exitReason?: string | null;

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

  @IsOptional()
  @IsString()
  @MaxLength(128)
  distributedGroup?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  worldSize?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  nodeRank?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  benchmarkName?: string | null;
}

export class MetricPointDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  key!: string;

  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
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

export class RunsImpactDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];
}

export class CompareRunsDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsOptional()
  @IsUUID()
  baselineRunId?: string;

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
  @IsIn(['booktabs', 'standard', 'ieee', 'plain'])
  style?: 'booktabs' | 'standard' | 'ieee' | 'plain';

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
  @IsBoolean()
  groupBySeed?: boolean;

  @IsOptional()
  @IsBoolean()
  useSiunitx?: boolean;

  @IsOptional()
  @IsBoolean()
  includeSignificance?: boolean;

  @IsOptional()
  @IsObject()
  metricDirections?: Record<string, MetricDirection>;
}

export class SyncLatexToPageDto extends ExportLatexDto {
  @IsUUID()
  pageId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetFilePath?: string;
}

export class ExportFigureDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsString()
  @MaxLength(128)
  metricKey!: string;

  @IsOptional()
  @IsIn(['pgfplots', 'svg'])
  format?: 'pgfplots' | 'svg';

  @IsOptional()
  @IsString()
  caption?: string;

  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsString()
  xLabel?: string;

  @IsOptional()
  @IsString()
  yLabel?: string;

  @IsOptional()
  @IsBoolean()
  groupBySeed?: boolean;

  @IsOptional()
  @IsInt()
  @Min(20)
  maxPoints?: number;
}

export class SyncFigureToPageDto extends ExportFigureDto {
  @IsUUID()
  pageId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetFilePath?: string;
}

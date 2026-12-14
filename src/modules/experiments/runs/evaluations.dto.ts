import { Type } from 'class-transformer';
import {
  IsArray,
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
import {
  EVALUATION_KINDS,
  type EvaluationKind,
} from '../core/types/experiments.type';

export class EvaluationEntryDto {
  @IsIn(EVALUATION_KINDS)
  kind!: EvaluationKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  key!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  step?: number;

  @IsObject()
  payload!: Record<string, unknown>;
}

export class AppendEvaluationsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EvaluationEntryDto)
  entries!: EvaluationEntryDto[];
}

export class CompareEvalSamplesDto {
  @IsUUID()
  baselineRunId!: string;

  @IsUUID()
  candidateRunId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  key?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  slice?: string;
}

export class FreezeRunDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class PowerTostAnalysisDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsString()
  @MaxLength(128)
  metricKey!: string;

  @IsOptional()
  @IsNumber()
  relativeMarginPct?: number;

  @IsOptional()
  @IsNumber()
  targetPower?: number;
}

export class RliableReportDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsString()
  @MaxLength(128)
  metricKey!: string;

  @IsOptional()
  @IsIn(['maximize', 'minimize'])
  direction?: 'maximize' | 'minimize';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  baselineMethod?: string;
}

export class ExportLatexMacrosDto {
  @IsArray()
  @IsUUID('all', { each: true })
  runIds!: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  metricKeys?: string[];

  @IsOptional()
  @IsInt()
  precision?: number;
}

export class SyncMacrosToPageDto extends ExportLatexMacrosDto {
  @IsUUID()
  pageId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetFilePath?: string;
}

export class SyncAllPageArtifactsDto {
  @IsUUID()
  pageId!: string;
}

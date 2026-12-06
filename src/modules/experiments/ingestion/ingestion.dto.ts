import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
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
  @IsObject()
  hyperparameters?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  summaryMetrics?: Record<string, unknown>;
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
  notes?: string;
}

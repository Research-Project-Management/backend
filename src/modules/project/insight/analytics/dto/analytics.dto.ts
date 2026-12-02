import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import type {
  ThroughputGranularity,
  ThroughputRange,
} from '../types/analytics.types';

export class GetThroughputQueryDto {
  @ApiPropertyOptional({ enum: ['14d', '30d', '90d'], default: '30d' })
  @IsOptional()
  @IsIn(['14d', '30d', '90d'])
  range?: ThroughputRange;

  @ApiPropertyOptional({ enum: ['day', 'week'] })
  @IsOptional()
  @IsIn(['day', 'week'])
  granularity?: ThroughputGranularity;
}

export class GetBreakdownQueryDto {
  @ApiPropertyOptional({ description: 'Filter breakdown by milestone UUID' })
  @IsOptional()
  @IsUUID()
  milestoneId?: string;
}

export class GetReportQueryDto {
  @ApiPropertyOptional({ default: 7, minimum: 1, maximum: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

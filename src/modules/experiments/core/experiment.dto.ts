import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ACM_DOMAINS,
  CONCLUSION_STATUSES,
  type AcmDomain,
  type ConclusionStatus,
} from './types/experiments.type';

export class CreateExperimentDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @ApiProperty()
  name!: string;

  @IsOptional()
  @IsIn(ACM_DOMAINS)
  @ApiPropertyOptional()
  domain?: AcmDomain;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  hypothesis?: string;

  @IsOptional()
  @IsIn(CONCLUSION_STATUSES)
  @ApiPropertyOptional()
  conclusionStatus?: ConclusionStatus;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  conclusionSummary?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  paperRefId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  protocolId?: string;
}

export class UpdateExperimentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsIn(ACM_DOMAINS)
  @ApiPropertyOptional()
  domain?: AcmDomain;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  hypothesis?: string | null;

  @IsOptional()
  @IsIn(CONCLUSION_STATUSES)
  @ApiPropertyOptional()
  conclusionStatus?: ConclusionStatus;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional()
  conclusionSummary?: string | null;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  paperRefId?: string | null;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  protocolId?: string | null;
}

export class LinkExperimentWorkItemDto {
  @ApiProperty()
  @IsUUID()
  workItemId!: string;

  @IsUUID()
  @ApiProperty()
  entityId!: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  experimentId?: string;

  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional()
  runId?: string;

  @IsString()
  @MaxLength(255)
  @ApiProperty()
  title!: string;
}

import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  ACM_DOMAINS,
  CONCLUSION_STATUSES,
  type AcmDomain,
  type ConclusionStatus,
} from './types/experiments.type';

export class CreateExperimentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsIn(ACM_DOMAINS)
  domain?: AcmDomain;

  @IsOptional()
  @IsString()
  hypothesis?: string;

  @IsOptional()
  @IsIn(CONCLUSION_STATUSES)
  conclusionStatus?: ConclusionStatus;

  @IsOptional()
  @IsString()
  conclusionSummary?: string;

  @IsOptional()
  @IsUUID()
  paperRefId?: string;

  @IsOptional()
  @IsUUID()
  protocolId?: string;
}

export class UpdateExperimentDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsIn(ACM_DOMAINS)
  domain?: AcmDomain;

  @IsOptional()
  @IsString()
  hypothesis?: string | null;

  @IsOptional()
  @IsIn(CONCLUSION_STATUSES)
  conclusionStatus?: ConclusionStatus;

  @IsOptional()
  @IsString()
  conclusionSummary?: string | null;

  @IsOptional()
  @IsUUID()
  paperRefId?: string | null;

  @IsOptional()
  @IsUUID()
  protocolId?: string | null;
}

export class LinkExperimentWorkItemDto {
  @IsUUID()
  workItemId!: string;

  @IsUUID()
  entityId!: string;

  @IsOptional()
  @IsUUID()
  experimentId?: string;

  @IsOptional()
  @IsUUID()
  runId?: string;

  @IsString()
  @MaxLength(255)
  title!: string;
}

import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ACM_DOMAINS, type AcmDomain } from './types/experiments.type';

export class CreateExperimentDto {
  @IsString()
  @MaxLength(32)
  code!: string;

  @IsString()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsIn(ACM_DOMAINS)
  domain?: AcmDomain;

  @IsOptional()
  @IsString()
  hypothesis?: string;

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
  @IsUUID()
  paperRefId?: string | null;

  @IsOptional()
  @IsUUID()
  protocolId?: string | null;
}

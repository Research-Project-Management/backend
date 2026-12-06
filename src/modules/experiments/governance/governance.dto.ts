import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  METRIC_DIRECTIONS,
  SWEEP_METHODS,
  type MetricDirection,
  type SweepMethod,
} from '../core/types/experiments.type';

export class ProtocolStepDto {
  @IsInt()
  @Min(1)
  stepNumber!: number;

  @IsString()
  title!: string;

  @IsOptional()
  @IsString()
  duration?: string;

  @IsString()
  commandOrAction!: string;

  @IsOptional()
  @IsString()
  expectedOutput?: string;

  @IsBoolean()
  isVerified!: boolean;
}

export class CreateProtocolDto {
  @IsString()
  @MaxLength(32)
  code!: string;

  @IsString()
  @MaxLength(255)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  doi?: string;

  @IsOptional()
  @IsString()
  abstract?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProtocolStepDto)
  steps?: ProtocolStepDto[];
}

export class UpdateProtocolStepsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProtocolStepDto)
  steps!: ProtocolStepDto[];
}

export class CreateSweepDto {
  @IsUUID()
  experimentId!: string;

  @IsString()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsIn(SWEEP_METHODS)
  method?: SweepMethod;

  @IsString()
  @MaxLength(128)
  objectiveKey!: string;

  @IsOptional()
  @IsIn(METRIC_DIRECTIONS)
  objectiveDirection?: MetricDirection;
}

export class CreateCapsuleDto {
  @IsUUID()
  runId!: string;

  @IsString()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  dockerDigest?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  baseImage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  pythonVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  cudaVersion?: string;
}

export class IssueTokenDto {
  @IsString()
  @MaxLength(128)
  name!: string;
}

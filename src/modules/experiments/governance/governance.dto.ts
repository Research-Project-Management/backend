import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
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
  METRIC_DIRECTIONS,
  SWEEP_METHODS,
  SWEEP_STATUSES,
  type MetricDirection,
  type SweepMethod,
  type SweepStatus,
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
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;

  @IsString()
  @IsNotEmpty()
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

export class SecondaryObjectiveDto {
  @IsString()
  @MaxLength(128)
  key!: string;

  @IsIn(METRIC_DIRECTIONS)
  direction!: MetricDirection;

  @IsOptional()
  @IsNumber()
  weight?: number;
}

export class CreateSweepDto {
  @IsUUID()
  experimentId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsIn(SWEEP_METHODS)
  method?: SweepMethod;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  objectiveKey!: string;

  @IsOptional()
  @IsIn(METRIC_DIRECTIONS)
  objectiveDirection?: MetricDirection;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxTrials?: number;

  @IsOptional()
  @IsObject()
  searchSpace?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  prunerConfig?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SecondaryObjectiveDto)
  secondaryObjectives?: SecondaryObjectiveDto[];
}

export class UpdateSweepDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsIn(SWEEP_STATUSES)
  status?: SweepStatus;

  @IsOptional()
  @IsInt()
  @Min(1)
  maxTrials?: number | null;
}

export class AskSweepSuggestionDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  runName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  device?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class CreateCapsuleDto {
  @IsUUID()
  runId!: string;

  @IsString()
  @IsNotEmpty()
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

  @IsOptional()
  @IsString()
  reproCommand?: string;

  @IsOptional()
  @IsString()
  gitDiffPatch?: string;

  @IsOptional()
  @IsString()
  envLockText?: string;

  @IsOptional()
  @IsBoolean()
  freezeSourceRun?: boolean;
}

export class IssueTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  name!: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

export class AttestCapsuleDto {
  @IsObject()
  observedMetrics!: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  checksumsPassed?: boolean;

  @IsOptional()
  @IsNumber()
  tolerance?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  verifierHost?: string;
}

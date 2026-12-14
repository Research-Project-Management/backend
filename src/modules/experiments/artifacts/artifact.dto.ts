import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ARTIFACT_KINDS,
  ARTIFACT_ROLES,
  ARTIFACT_STAGES,
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactStage,
} from '../core/types/experiments.type';

export class CreateArtifactDto {
  @IsOptional()
  @IsUUID()
  fileNodeId?: string;

  @IsIn(ARTIFACT_KINDS)
  kind!: ArtifactKind;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  format?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sizeBytes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsOptional()
  @IsIn(ARTIFACT_STAGES)
  stage?: ArtifactStage;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class LinkArtifactDto {
  @IsUUID()
  runId!: string;

  @IsIn(ARTIFACT_ROLES)
  role!: ArtifactRole;
}

export class PresignArtifactUploadDto {
  @IsString()
  @MaxLength(255)
  filename!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  mimeType?: string;

  @IsInt()
  @Min(1)
  sizeBytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsIn(ARTIFACT_KINDS)
  kind!: ArtifactKind;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  format?: string;

  @IsOptional()
  @IsIn(ARTIFACT_STAGES)
  stage?: ArtifactStage;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsUUID()
  runId?: string;

  @IsOptional()
  @IsIn(ARTIFACT_ROLES)
  role?: ArtifactRole;
}

export class CompletedMultipartPartDto {
  @IsInt()
  @Min(1)
  partNumber!: number;

  @IsString()
  etag!: string;
}

export class CompleteArtifactUploadDto {
  @IsIn(['single', 'multipart'])
  mode!: 'single' | 'multipart';

  @IsOptional()
  @IsString()
  storageKey?: string;

  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CompletedMultipartPartDto)
  parts?: CompletedMultipartPartDto[];

  @IsString()
  @MaxLength(255)
  filename!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  mimeType?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  sizeBytes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsIn(ARTIFACT_KINDS)
  kind!: ArtifactKind;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  format?: string;

  @IsOptional()
  @IsIn(ARTIFACT_STAGES)
  stage?: ArtifactStage;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsUUID()
  runId?: string;

  @IsOptional()
  @IsIn(ARTIFACT_ROLES)
  role?: ArtifactRole;
}

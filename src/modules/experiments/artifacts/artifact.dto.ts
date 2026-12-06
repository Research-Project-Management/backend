import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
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

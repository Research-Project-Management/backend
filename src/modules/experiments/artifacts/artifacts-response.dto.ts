import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArtifactKind, ArtifactRole, ArtifactStage } from '@prisma/client';

export class ArtifactRunRefDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'completed' })
  status!: string;
}

export class ArtifactRunLinkDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  runId!: string;

  @ApiProperty({ enum: ArtifactRole })
  role!: ArtifactRole;

  @ApiPropertyOptional({ type: ArtifactRunRefDto })
  run?: ArtifactRunRefDto;
}

export class ArtifactCountDto {
  @ApiProperty({ example: 0 })
  runLinks!: number;
}

export class ArtifactBaseResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: String, nullable: true })
  fileNodeId!: string | null;

  @ApiProperty({ enum: ArtifactKind })
  kind!: ArtifactKind;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'v1' })
  version!: string;

  @ApiProperty({ type: String, nullable: true })
  format!: string | null;

  @ApiProperty({ example: 1024 })
  sizeBytes!: number;

  @ApiProperty({ type: String, nullable: true })
  sha256!: string | null;

  @ApiProperty({ enum: ArtifactStage })
  stage!: ArtifactStage;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metadata!: Record<string, unknown>;

  @ApiProperty()
  createdById!: string;

  @ApiProperty({ type: Date, nullable: true })
  deletedAt!: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ArtifactResponseDto extends ArtifactBaseResponseDto {
  @ApiPropertyOptional({ type: ArtifactCountDto })
  _count?: ArtifactCountDto;

  @ApiPropertyOptional({ type: [ArtifactRunLinkDto] })
  runLinks?: ArtifactRunLinkDto[];
}

export class ArtifactDownloadInfoResponseDto {
  @ApiProperty()
  url!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty({ example: 1024 })
  sizeBytes!: number;

  @ApiProperty({ type: String, nullable: true })
  sha256!: string | null;
}

export class ArtifactPresignPartDto {
  @ApiProperty({ example: 1 })
  partNumber!: number;

  @ApiProperty()
  url!: string;
}

export class ArtifactPresignResponseDto {
  @ApiProperty()
  deduplicated!: boolean;

  @ApiProperty({ enum: ['instant_cas', 'multipart', 'single'] })
  mode!: 'instant_cas' | 'multipart' | 'single';

  @ApiPropertyOptional({ type: ArtifactBaseResponseDto })
  artifact?: ArtifactBaseResponseDto;

  @ApiPropertyOptional()
  sessionId?: string;

  @ApiPropertyOptional()
  uploadId?: string;

  @ApiPropertyOptional()
  storageKey?: string;

  @ApiPropertyOptional({ example: 8388608 })
  partSize?: number;

  @ApiPropertyOptional({ example: 3 })
  totalParts?: number;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Presigned multipart part descriptors',
  })
  parts?: Record<string, unknown>[];

  @ApiPropertyOptional({ type: String, nullable: true })
  uploadUrl?: string | null;

  @ApiPropertyOptional({ example: 3600 })
  expiresIn?: number;
}

export class ArtifactCompleteUploadResponseDto {
  @ApiProperty({ type: ArtifactBaseResponseDto })
  artifact!: ArtifactBaseResponseDto;

  @ApiProperty()
  isDeduplicated!: boolean;
}

export class DeleteArtifactResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;
}

export class ArtifactRunLinkRowResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  runId!: string;

  @ApiProperty()
  artifactId!: string;

  @ApiProperty({ enum: ArtifactRole })
  role!: ArtifactRole;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class UnlinkArtifactResponseDto {
  @ApiProperty({ example: true })
  unlinked!: boolean;
}

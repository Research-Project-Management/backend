import { ApiProperty } from '@nestjs/swagger';

/** Run record returned to SDK clients (core fields; additional run fields may be present). */
export class IngestRunResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  experimentId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'running' })
  status!: string;

  @ApiProperty({ type: String, nullable: true })
  sweepId!: string | null;

  @ApiProperty({ type: Date })
  startedAt!: Date;

  @ApiProperty({ type: Number, nullable: true })
  durationMs!: number | null;

  @ApiProperty()
  isFrozen!: boolean;
}

export class IngestHeartbeatResponseDto {
  @ApiProperty({ example: true })
  alive!: boolean;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  timestamp!: string;
}

export class IngestCountResponseDto {
  @ApiProperty({ example: 10 })
  count!: number;
}

export class IngestPrunerDecisionDto {
  @ApiProperty()
  shouldPrune!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  rung!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  threshold!: number | null;
}

export class IngestBatchResponseDto {
  @ApiProperty({ example: 10 })
  metricsLogged!: number;

  @ApiProperty({ example: 5 })
  logsLogged!: number;

  @ApiProperty()
  updatedRun!: boolean;

  @ApiProperty({ required: false })
  shouldPrune?: boolean;

  @ApiProperty({ type: IngestPrunerDecisionDto, required: false })
  pruner?: IngestPrunerDecisionDto;
}

export class IngestSweepTrialResponseDto {
  @ApiProperty()
  trialNumber!: number;

  @ApiProperty()
  sweepId!: string;

  @ApiProperty()
  experimentId!: string;

  @ApiProperty()
  runId!: string;

  @ApiProperty()
  runName!: string;

  @ApiProperty()
  objectiveKey!: string;

  @ApiProperty()
  objectiveDirection!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  hyperparameters!: Record<string, unknown>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  prunerConfig!: Record<string, unknown> | null;
}

export class IngestCapsuleAttestationResponseDto {
  @ApiProperty()
  capsuleId!: string;
}

/** Artifact record (core fields; additional artifact fields may be present). */
export class IngestArtifactResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  linkedRunId!: string | null;
}

export class IngestPresignResponseDto {
  @ApiProperty()
  deduplicated!: boolean;

  @ApiProperty({ enum: ['instant_cas', 'multipart', 'single'] })
  mode!: 'instant_cas' | 'multipart' | 'single';

  @ApiProperty({ type: IngestArtifactResponseDto, required: false })
  artifact?: IngestArtifactResponseDto;

  @ApiProperty({ type: String, required: false })
  sessionId?: string;

  @ApiProperty({ type: String, required: false })
  uploadId?: string;

  @ApiProperty({ type: String, required: false })
  storageKey?: string;

  @ApiProperty({ type: Number, required: false })
  partSize?: number;

  @ApiProperty({ type: Number, required: false })
  totalParts?: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    required: false,
  })
  parts?: Record<string, unknown>[];

  @ApiProperty({ type: String, nullable: true, required: false })
  uploadUrl?: string | null;

  @ApiProperty({ type: Number, required: false })
  expiresIn?: number;
}

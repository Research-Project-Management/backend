import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RunStatus } from '@prisma/client';

export class RunExperimentRefDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ['manual', 'sdk', 'system'] })
  captureSource!: 'manual' | 'sdk' | 'system' | 'clone';
}

export class ExperimentRunResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty({ format: 'uuid' })
  experimentId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  sweepId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  protocolId!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: RunStatus })
  status!: RunStatus;

  @ApiPropertyOptional({ type: String, nullable: true })
  device?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  gitRepository?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  gitBranch?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  gitCommit?: string | null;

  @ApiProperty()
  isFrozen!: boolean;

  @ApiProperty({ type: Date, nullable: true })
  frozenAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  frozenReason!: string | null;

  @ApiProperty()
  isStarred!: boolean;

  @ApiProperty()
  isBaseline!: boolean;

  @ApiProperty()
  isSota!: boolean;

  @ApiProperty({ type: String, nullable: true })
  benchmarkName!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  distributedGroup?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  worldSize?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  nodeRank?: number | null;

  @ApiProperty({ type: Number, nullable: true })
  durationMs!: number | null;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  hyperparameters!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  summaryMetrics!: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  systemMetadata?: Record<string, unknown>;

  @ApiProperty({ format: 'uuid' })
  createdById!: string;

  @ApiProperty({ type: Date })
  startedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  lastHeartbeatAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  finishedAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  deletedAt!: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty()
  isStalled!: boolean;

  @ApiPropertyOptional({ type: RunExperimentRefDto })
  experiment?: RunExperimentRefDto;
}

export class ExperimentRunListResponseDto {
  @ApiProperty({ type: [ExperimentRunResponseDto] })
  items!: ExperimentRunResponseDto[];

  @ApiProperty({ example: 12 })
  total!: number;

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  nextCursor!: string | null;

  @ApiProperty({ example: false })
  hasNextPage!: boolean;
}

export class RunFacetsCountsDto {
  @ApiProperty()
  all!: number;

  @ApiProperty()
  starred!: number;

  @ApiProperty()
  benchmarks!: number;

  @ApiProperty()
  trash!: number;

  @ApiProperty()
  stalled!: number;
}

export class RunFacetsResponseDto {
  @ApiProperty({ type: RunFacetsCountsDto })
  counts!: RunFacetsCountsDto;

  @ApiProperty({ type: [String] })
  devices!: string[];

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ type: [String] })
  metricKeys!: string[];

  @ApiProperty({ type: [String] })
  paramKeys!: string[];
}

export class RunImpactResponseDto {
  @ApiProperty()
  runCount!: number;

  @ApiProperty()
  capsuleCount!: number;

  @ApiProperty()
  pageSyncCount!: number;

  @ApiProperty({ type: [String] })
  affectedPaths!: string[];
}

export class EmptyRunTrashResponseDto {
  @ApiProperty()
  deletedRuns!: number;

  @ApiProperty()
  deletedGroups!: number;
}

export class SoftDeleteRunResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;
}

export class PermanentDeleteRunResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ example: true })
  permanent!: boolean;
}

export class RunMetricPointResponseDto {
  @ApiPropertyOptional({ format: 'uuid' })
  id?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  runId?: string;

  @ApiProperty()
  key!: string;

  @ApiProperty()
  step!: number;

  @ApiProperty()
  value!: number;

  @ApiPropertyOptional({ type: Date })
  recordedAt?: Date;
}

export class AppendCountResponseDto {
  @ApiProperty()
  count!: number;
}

export class RunLogEntryResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  runId!: string;

  @ApiProperty()
  seq!: number;

  @ApiProperty()
  level!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

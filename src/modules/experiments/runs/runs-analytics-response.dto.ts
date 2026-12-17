import { ApiProperty } from '@nestjs/swagger';

export class RunComparisonParamDiffDto {
  @ApiProperty()
  key!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  values!: Record<string, unknown>;

  @ApiProperty()
  differs!: boolean;
}

export class RunComparisonDeltaRowDto {
  @ApiProperty({ format: 'uuid' })
  runId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  isBaseline!: boolean;

  @ApiProperty()
  isSota!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metrics!: Record<string, number | null>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  deltas!: Record<string, number | null>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  cells!: Record<string, unknown>;

  @ApiProperty({ type: [String] })
  changedParams!: string[];

  @ApiProperty()
  ablationFactor!: string;

  @ApiProperty()
  isParetoOptimal!: boolean;
}

export class CompareRunsResponseDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  baselineRunId!: string | null;

  @ApiProperty({ type: [String] })
  metricKeys!: string[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  metricDirections!: Record<string, string>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  bestRunIds!: Record<string, string | null>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  secondBestRunIds!: Record<string, string | null>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metricColumns!: Record<string, unknown>;

  @ApiProperty({ type: [RunComparisonDeltaRowDto] })
  rows!: RunComparisonDeltaRowDto[];

  @ApiProperty({ type: [RunComparisonParamDiffDto] })
  paramDiffs!: RunComparisonParamDiffDto[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  seedGroups!: Array<Record<string, unknown>>;

  @ApiProperty({ type: [String] })
  paretoOptimalRunIds!: string[];
}

export class MetricsMatrixStepRowDto {
  @ApiProperty()
  step!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  values!: Record<string, Record<string, number>>;
}

export class BatchRunMetricsMatrixResponseDto {
  @ApiProperty({ type: [String] })
  runIds!: string[];

  @ApiProperty({ type: [String] })
  metricKeys!: string[];

  @ApiProperty({ type: [MetricsMatrixStepRowDto] })
  steps!: MetricsMatrixStepRowDto[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  summaries!: Record<string, unknown>;
}

export class ExportRunLatexResponseDto {
  @ApiProperty()
  latex!: string;

  @ApiProperty()
  runCount!: number;
}

export class SyncLatexToPageResponseDto {
  @ApiProperty({ type: String, nullable: true })
  syncId!: string | null;

  @ApiProperty({ example: 'table' })
  artifactType!: string;

  @ApiProperty({ format: 'uuid' })
  pageId!: string;

  @ApiProperty({ type: String, nullable: true })
  docId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  fileId!: string | null;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  filePath!: string;

  @ApiProperty()
  created!: boolean;

  @ApiProperty({ enum: ['created', 'updated'] })
  action!: 'created' | 'updated';

  @ApiProperty()
  runCount!: number;

  @ApiProperty()
  contentHash!: string;

  @ApiProperty()
  latex!: string;
}

export class ExportRunFigureResponseDto {
  @ApiProperty()
  content!: string;

  @ApiProperty({ enum: ['pgfplots', 'svg'] })
  format!: 'pgfplots' | 'svg';

  @ApiProperty({ enum: ['tex', 'svg'] })
  extension!: 'tex' | 'svg';

  @ApiProperty()
  seriesCount!: number;

  @ApiProperty()
  latexSnippet!: string;

  @ApiProperty()
  runCount!: number;
}

export class SyncFigureToPageResponseDto {
  @ApiProperty({ type: String, nullable: true })
  syncId!: string | null;

  @ApiProperty({ example: 'figure' })
  artifactType!: string;

  @ApiProperty({ format: 'uuid' })
  pageId!: string;

  @ApiProperty({ type: String, nullable: true })
  docId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  fileId!: string | null;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  filePath!: string;

  @ApiProperty({ enum: ['created', 'updated'] })
  action!: 'created' | 'updated';

  @ApiProperty()
  runCount!: number;

  @ApiProperty()
  seriesCount!: number;

  @ApiProperty({ enum: ['pgfplots', 'svg'] })
  format!: 'pgfplots' | 'svg';

  @ApiProperty()
  contentHash!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  latexSnippet!: string;
}

export class ExperimentPageSyncResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  experimentId!: string | null;

  @ApiProperty({ format: 'uuid' })
  pageId!: string;

  @ApiProperty({ type: String, nullable: true })
  docId!: string | null;

  @ApiProperty({ enum: ['table', 'figure', 'macros'] })
  artifactType!: 'table' | 'figure' | 'macros';

  @ApiProperty()
  targetPath!: string;

  @ApiProperty()
  tableLabel!: string;

  @ApiProperty({ type: [String] })
  runIds!: string[];

  @ApiProperty({ type: [String] })
  metricKeys!: string[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  optionsJson!: Record<string, unknown>;

  @ApiProperty({ type: Date })
  syncedAt!: Date;

  @ApiProperty()
  driftStatus!: string;

  @ApiProperty()
  driftSummary!: string;

  @ApiProperty({ type: [String] })
  missingOrTrashedRunIds!: string[];

  @ApiProperty({ type: [String] })
  candidateBetterRunIds!: string[];
}

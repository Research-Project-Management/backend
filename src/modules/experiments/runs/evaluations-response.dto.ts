import { ApiProperty } from '@nestjs/swagger';
import { RunStatus } from '@prisma/client';

export class ExportLatexMacrosResponseDto {
  @ApiProperty({ description: 'Generated LaTeX \\newcommand macros' })
  latex!: string;

  @ApiProperty({ example: 3 })
  runCount!: number;
}

export class SyncMacrosToPageResponseDto {
  @ApiProperty()
  pageId!: string;

  @ApiProperty({ description: 'Page file id (empty string when unavailable)' })
  fileId!: string;

  @ApiProperty({ example: 'tables/experiments_macros.tex' })
  filePath!: string;

  @ApiProperty({ description: 'SHA-256 hex of the generated LaTeX' })
  contentHash!: string;

  @ApiProperty()
  latex!: string;
}

export class SyncAllPageArtifactsResponseDto {
  @ApiProperty()
  pageId!: string;

  @ApiProperty({ example: 2 })
  syncedCount!: number;

  @ApiProperty({ type: [String] })
  syncedPaths!: string[];
}

export class SampleDiffSliceBreakdownDto {
  @ApiProperty()
  slice!: string;

  @ApiProperty()
  count!: number;

  @ApiProperty()
  baselineAccuracy!: number;

  @ApiProperty()
  candidateAccuracy!: number;

  @ApiProperty()
  deltaAccuracy!: number;
}

export class SampleDiffEntryDto {
  @ApiProperty()
  sampleId!: string;

  @ApiProperty()
  slice!: string;

  @ApiProperty()
  input!: string;

  @ApiProperty()
  target!: string;

  @ApiProperty()
  baselinePrediction!: string;

  @ApiProperty()
  candidatePrediction!: string;

  @ApiProperty()
  baselineCorrect!: boolean;

  @ApiProperty()
  candidateCorrect!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  lossDelta!: number | null;

  @ApiProperty({
    enum: ['improvement', 'regression', 'both_correct', 'persistent_error'],
  })
  category!: 'improvement' | 'regression' | 'both_correct' | 'persistent_error';
}

export class CompareEvalSamplesResponseDto {
  @ApiProperty()
  totalMatched!: number;

  @ApiProperty()
  improvements!: number;

  @ApiProperty()
  regressions!: number;

  @ApiProperty()
  persistentErrors!: number;

  @ApiProperty()
  bothCorrect!: number;

  @ApiProperty({ type: [SampleDiffSliceBreakdownDto] })
  sliceBreakdown!: SampleDiffSliceBreakdownDto[];

  @ApiProperty({ type: [SampleDiffEntryDto] })
  entries!: SampleDiffEntryDto[];
}

export class PowerCurvePointDto {
  @ApiProperty()
  seeds!: number;

  @ApiProperty()
  power!: number;
}

export class PowerAnalysisEstimateDto {
  @ApiProperty()
  recommendedSeedsPerGroup!: number;

  @ApiProperty()
  achievedPower!: number;

  @ApiProperty()
  effectSizeD!: number;

  @ApiProperty()
  alpha!: number;

  @ApiProperty()
  targetPower!: number;

  @ApiProperty({ type: Number, nullable: true })
  powerAtCurrentSeeds!: number | null;

  @ApiProperty({ type: [PowerCurvePointDto] })
  curve!: PowerCurvePointDto[];
}

export class TostEquivalenceDto {
  @ApiProperty()
  pTost!: number;

  @ApiProperty()
  pLower!: number;

  @ApiProperty()
  pUpper!: number;

  @ApiProperty()
  meanDiff!: number;

  @ApiProperty()
  marginAbs!: number;

  @ApiProperty()
  ci90Low!: number;

  @ApiProperty()
  ci90High!: number;

  @ApiProperty()
  isEquivalent!: boolean;
}

export class PowerTostComparisonDto {
  @ApiProperty()
  candidateLabel!: string;

  @ApiProperty()
  candidateSeeds!: number;

  @ApiProperty()
  baselineSeeds!: number;

  @ApiProperty({
    type: TostEquivalenceDto,
    nullable: true,
    description: 'Null when either group has fewer than 3 finite values',
  })
  tost!: TostEquivalenceDto | null;

  @ApiProperty({ type: PowerAnalysisEstimateDto })
  power!: PowerAnalysisEstimateDto;
}

export class PowerTostAnalysisResponseDto {
  @ApiProperty({ type: String, nullable: true })
  baselineLabel!: string | null;

  @ApiProperty({ type: PowerAnalysisEstimateDto })
  power!: PowerAnalysisEstimateDto;

  @ApiProperty({ type: [PowerTostComparisonDto] })
  comparisons!: PowerTostComparisonDto[];
}

export class RliableProfilePointDto {
  @ApiProperty()
  tau!: number;

  @ApiProperty()
  fractionAbove!: number;
}

export class RliableMethodAggregateDto {
  @ApiProperty()
  methodName!: string;

  @ApiProperty()
  benchmarkCount!: number;

  @ApiProperty()
  totalRuns!: number;

  @ApiProperty()
  iqm!: number;

  @ApiProperty()
  iqmCi95Low!: number;

  @ApiProperty()
  iqmCi95High!: number;

  @ApiProperty()
  meanNormalized!: number;

  @ApiProperty()
  medianNormalized!: number;

  @ApiProperty()
  optimalityGap!: number;

  @ApiProperty()
  probabilityOfImprovementVsBaseline!: number;

  @ApiProperty({ type: [RliableProfilePointDto] })
  performanceProfile!: RliableProfilePointDto[];
}

export class RliableReportResponseDto {
  @ApiProperty({ type: [String] })
  benchmarks!: string[];

  @ApiProperty({ type: String, nullable: true })
  baselineMethod!: string | null;

  @ApiProperty({ type: [RliableMethodAggregateDto] })
  methods!: RliableMethodAggregateDto[];
}

export class RunEvaluationItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  runId!: string;

  @ApiProperty({ example: 'samples' })
  kind!: string;

  @ApiProperty()
  key!: string;

  @ApiProperty({ example: 0 })
  step!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Free-form evaluation payload (enriched per kind)',
  })
  payload!: Record<string, unknown>;

  @ApiProperty({ type: Date })
  recordedAt!: Date;
}

export class ListEvaluationsResponseDto {
  @ApiProperty({ type: [RunEvaluationItemDto] })
  items!: RunEvaluationItemDto[];

  @ApiProperty({ type: [Number] })
  availableSteps!: number[];
}

export class AppendEvaluationsResponseDto {
  @ApiProperty({ example: 2 })
  count!: number;
}

export class FrozenRunResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  experimentId!: string;

  @ApiProperty({ type: String, nullable: true })
  sweepId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  protocolId!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: RunStatus })
  status!: RunStatus;

  @ApiProperty()
  isFrozen!: boolean;

  @ApiProperty({ type: Date, nullable: true })
  frozenAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  frozenReason!: string | null;

  @ApiProperty({ type: Boolean })
  isStarred!: boolean;

  @ApiProperty({ type: Boolean })
  isBaseline!: boolean;

  @ApiProperty({ type: Boolean })
  isSota!: boolean;

  @ApiProperty({ type: String, nullable: true })
  benchmarkName!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  durationMs!: number | null;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  hyperparameters!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  summaryMetrics!: Record<string, unknown>;

  @ApiProperty()
  createdById!: string;

  @ApiProperty({ type: Date })
  startedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  finishedAt!: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

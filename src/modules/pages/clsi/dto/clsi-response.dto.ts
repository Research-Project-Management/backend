import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';

const OUTCOMES = [
  'success',
  'stopped-on-first-error',
  'failure',
  'timedout',
  'terminated',
  'validation-problems',
  'clsi-unavailable',
  'rate-limited',
] as const;

export class CompileLogMetaResponseDto {
  @ApiProperty({ example: 10240 })
  sizeBytes!: number;

  @ApiProperty()
  truncated!: boolean;

  @ApiProperty({ type: String, required: false })
  logArtifactUrl?: string;

  @ApiProperty({ type: [String], required: false })
  bibLogFiles?: string[];
}

export class CompilerDiagnosticQuickFixDto {
  @ApiProperty()
  description!: string;

  @ApiProperty()
  replacementText!: string;
}

export class CompilerDiagnosticExplanationDto {
  @ApiProperty()
  title!: string;

  @ApiProperty()
  whyItHappened!: string;

  @ApiProperty()
  howToFix!: string;
}

export class CompilerDiagnosticResponseDto {
  @ApiProperty({ type: String, required: false })
  file?: string;

  @ApiProperty({ type: Number, nullable: true })
  line!: number | null;

  @ApiProperty({ type: Number, required: false })
  column?: number;

  @ApiProperty()
  message!: string;

  @ApiProperty({ type: String, required: false })
  context?: string;

  @ApiProperty({ enum: ['error', 'warning', 'badbox', 'info'] })
  severity!: 'error' | 'warning' | 'badbox' | 'info';

  @ApiProperty({
    enum: ['error', 'warning', 'badbox', 'info'],
    required: false,
  })
  category?: 'error' | 'warning' | 'badbox' | 'info';

  @ApiProperty({
    enum: ['font', 'package', 'citation', 'reference', 'badbox'],
    required: false,
  })
  warningSubtype?: 'font' | 'package' | 'citation' | 'reference' | 'badbox';

  @ApiProperty({ enum: ['tex', 'bibtex', 'biber', 'system'], required: false })
  source?: 'tex' | 'bibtex' | 'biber' | 'system';

  @ApiProperty({ type: String, required: false })
  highlightCommand?: string;

  @ApiProperty({ type: String, required: false })
  code?: string;

  @ApiProperty({ type: String, required: false })
  suggestion?: string;

  @ApiProperty({ type: CompilerDiagnosticQuickFixDto, required: false })
  quickFix?: CompilerDiagnosticQuickFixDto;

  @ApiProperty({ type: CompilerDiagnosticExplanationDto, required: false })
  explanation?: CompilerDiagnosticExplanationDto;
}

export class DiagnosticsSummaryResponseDto {
  @ApiProperty()
  totalErrors!: number;

  @ApiProperty()
  totalWarnings!: number;

  @ApiProperty()
  totalBadboxes!: number;

  @ApiProperty()
  suppressedCascadeCount!: number;

  @ApiProperty()
  truncated!: boolean;
}

export class DiscoveredOutputFileResponseDto {
  @ApiProperty()
  path!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty({ type: Date })
  mtime!: Date;

  @ApiProperty()
  isMainPdf!: boolean;

  @ApiProperty()
  isLog!: boolean;

  @ApiProperty()
  isSynctex!: boolean;
}

export class OffendingFileResponseDto {
  @ApiProperty()
  path!: string;

  @ApiProperty()
  sizeBytes!: number;
}

export class CompileValidationIssueResponseDto {
  @ApiProperty({ enum: ['mainFile', 'conflictedPaths', 'sizeCheck'] })
  code!: 'mainFile' | 'conflictedPaths' | 'sizeCheck';

  @ApiProperty()
  message!: string;

  @ApiProperty({ type: String, required: false })
  mainFile?: string;

  @ApiProperty({ type: [String], required: false })
  availableTexFiles?: string[];

  @ApiProperty({ type: [String], required: false })
  paths?: string[];

  @ApiProperty({ type: Number, required: false })
  totalBytes?: number;

  @ApiProperty({ type: Number, required: false })
  limitBytes?: number;

  @ApiProperty({ type: Number, required: false })
  fileLimitBytes?: number;

  @ApiProperty({ type: [OffendingFileResponseDto], required: false })
  offendingFiles?: OffendingFileResponseDto[];
}

export class CompileResultResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty({ enum: ['success', 'failure'] })
  status!: 'success' | 'failure';

  @ApiProperty({ enum: OUTCOMES, required: false })
  outcome?: (typeof OUTCOMES)[number];

  @ApiProperty({
    type: String,
    required: false,
    description: 'Base64-encoded PDF (inline response mode).',
  })
  pdf?: string;

  @ApiProperty({ type: String, required: false })
  pdfArtifactUrl?: string;

  @ApiProperty({ type: String, required: false })
  synctexArtifactUrl?: string;

  @ApiProperty({ type: Boolean, required: false })
  synctexAvailable?: boolean;

  @ApiProperty({ type: Number, required: false })
  pdfSizeBytes?: number;

  @ApiProperty({ type: String, required: false })
  synctex?: string;

  @ApiProperty({ type: String, required: false })
  error?: string;

  @ApiProperty()
  logs!: string;

  @ApiProperty({ type: CompileLogMetaResponseDto, required: false })
  logMeta?: CompileLogMetaResponseDto;

  @ApiProperty({ type: [CompilerDiagnosticResponseDto], required: false })
  diagnostics?: CompilerDiagnosticResponseDto[];

  @ApiProperty({ type: DiagnosticsSummaryResponseDto, required: false })
  diagnosticsSummary?: DiagnosticsSummaryResponseDto;

  @ApiProperty({ type: [DiscoveredOutputFileResponseDto], required: false })
  outputFiles?: DiscoveredOutputFileResponseDto[];

  @ApiProperty({ type: [CompileValidationIssueResponseDto], required: false })
  validationIssues?: CompileValidationIssueResponseDto[];

  @ApiProperty()
  durationMs!: number;

  @ApiProperty({ type: Boolean, required: false })
  timedOut?: boolean;
}

export class CancelCompileResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ description: 'Whether an active compilation was cancelled.' })
  cancelled!: boolean;
}

export class WordCountSectionResponseDto {
  @ApiProperty()
  title!: string;

  @ApiProperty()
  level!: string;

  @ApiProperty()
  line!: number;

  @ApiProperty()
  words!: number;
}

export class WordCountFileStatsResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, required: false })
  path?: string;

  @ApiProperty()
  words!: number;

  @ApiProperty()
  wordsInText!: number;

  @ApiProperty()
  wordsInHeaders!: number;

  @ApiProperty()
  wordsInCaptions!: number;

  @ApiProperty({ type: Number, required: false })
  wordsInBibliography?: number;

  @ApiProperty()
  headers!: number;

  @ApiProperty()
  floats!: number;

  @ApiProperty()
  math!: number;

  @ApiProperty()
  mathInlines!: number;

  @ApiProperty()
  mathDisplayed!: number;
}

export class WordCountStatsResponseDto {
  @ApiProperty()
  wordsInText!: number;

  @ApiProperty()
  wordsInHeaders!: number;

  @ApiProperty()
  wordsInCaptions!: number;

  @ApiProperty({ type: Number, required: false })
  wordsInBibliography?: number;

  @ApiProperty()
  headers!: number;

  @ApiProperty()
  floats!: number;

  @ApiProperty()
  mathInlines!: number;

  @ApiProperty()
  mathDisplayed!: number;

  @ApiProperty()
  totalWords!: number;

  @ApiProperty()
  charactersWithSpaces!: number;

  @ApiProperty()
  charactersNoSpaces!: number;

  @ApiProperty({ type: Number, required: false })
  cjkCharacters?: number;

  @ApiProperty({ type: Number, required: false })
  readingTimeMinutes?: number;

  @ApiProperty({ type: [WordCountSectionResponseDto], required: false })
  sections?: WordCountSectionResponseDto[];

  @ApiProperty({ type: [WordCountFileStatsResponseDto], required: false })
  perFileStats?: WordCountFileStatsResponseDto[];

  @ApiProperty()
  rawOutput!: string;
}

export class WordCountResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty({ type: WordCountStatsResponseDto, required: false })
  stats?: WordCountStatsResponseDto;

  @ApiProperty({ type: String, required: false })
  error?: string;
}

export class SyncPointResponseDto {
  @ApiProperty()
  page!: number;

  @ApiProperty()
  x!: number;

  @ApiProperty()
  y!: number;

  @ApiProperty()
  width!: number;

  @ApiProperty()
  height!: number;

  @ApiProperty({ enum: ['exact', 'approximate'] })
  precision!: 'exact' | 'approximate';
}

export class ForwardSyncResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty({ type: SyncPointResponseDto, required: false })
  result?: SyncPointResponseDto;

  @ApiProperty({ type: String, required: false })
  error?: string;
}

export class ReverseSyncPointResponseDto {
  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;

  @ApiProperty()
  column!: number;

  @ApiProperty({ enum: ['coordinate_match'] })
  precision!: 'coordinate_match';
}

export class ReverseSyncResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty({ type: ReverseSyncPointResponseDto, required: false })
  result?: ReverseSyncPointResponseDto;

  @ApiProperty({ type: String, required: false })
  error?: string;
}

export class AuxFileInfoResponseDto {
  @ApiProperty()
  name!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  ext!: string;
}

export class AuxFileListResponseDto {
  @ApiProperty({ type: [AuxFileInfoResponseDto] })
  files!: AuxFileInfoResponseDto[];
}

export class CleanScratchResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  spaceId!: string;
}

export class BinaryStatusResponseDto {
  @ApiProperty()
  available!: boolean;

  @ApiProperty({ type: String, required: false })
  version?: string;

  @ApiProperty({ type: String, required: false })
  error?: string;
}

export class ClsiScratchDirectoryHealthDto {
  @ApiProperty()
  path!: string;

  @ApiProperty()
  writable!: boolean;
}

export class ClsiSandboxHealthDto {
  @ApiProperty()
  runner!: string;

  @ApiProperty({ enum: ['container', 'local-unsafe'] })
  mode!: 'container' | 'local-unsafe';
}

export class ClsiCompilersHealthDto {
  @ApiProperty({ type: BinaryStatusResponseDto })
  latexmk!: BinaryStatusResponseDto;

  @ApiProperty({ type: BinaryStatusResponseDto })
  pdflatex!: BinaryStatusResponseDto;

  @ApiProperty({ type: BinaryStatusResponseDto })
  xelatex!: BinaryStatusResponseDto;

  @ApiProperty({ type: BinaryStatusResponseDto })
  lualatex!: BinaryStatusResponseDto;

  @ApiProperty({ type: BinaryStatusResponseDto })
  biber!: BinaryStatusResponseDto;

  @ApiProperty({ type: BinaryStatusResponseDto })
  bibtex!: BinaryStatusResponseDto;
}

export class ClsiRemoteHealthDto {
  @ApiProperty({ type: String, nullable: true })
  url!: string | null;

  @ApiProperty()
  reachable!: boolean;
}

export class ClsiHealthReportResponseDto {
  @ApiProperty({ enum: ['healthy', 'degraded', 'unhealthy'] })
  status!: 'healthy' | 'degraded' | 'unhealthy';

  @ApiProperty()
  uptimeSeconds!: number;

  @ApiProperty()
  timestamp!: string;

  @ApiProperty({ type: ClsiScratchDirectoryHealthDto })
  scratchDirectory!: ClsiScratchDirectoryHealthDto;

  @ApiProperty({ type: ClsiSandboxHealthDto })
  sandbox!: ClsiSandboxHealthDto;

  @ApiProperty({ type: ClsiCompilersHealthDto })
  compilers!: ClsiCompilersHealthDto;

  @ApiProperty({ type: ClsiRemoteHealthDto, required: false })
  remote?: ClsiRemoteHealthDto;
}

export class ClsiEngineStatsResponseDto {
  @ApiProperty()
  count!: number;

  @ApiProperty()
  avgMs!: number;

  @ApiProperty()
  minMs!: number;

  @ApiProperty()
  maxMs!: number;
}

@ApiExtraModels(ClsiEngineStatsResponseDto)
export class ClsiMetricsSummaryResponseDto {
  @ApiProperty()
  totalCompiles!: number;

  @ApiProperty()
  successfulCompiles!: number;

  @ApiProperty()
  failedCompiles!: number;

  @ApiProperty()
  cacheHits!: number;

  @ApiProperty()
  cacheMisses!: number;

  @ApiProperty()
  cacheHitRate!: number;

  @ApiProperty()
  timeouts!: number;

  @ApiProperty()
  totalPdfBytes!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(ClsiEngineStatsResponseDto) },
    description: 'Per-engine duration statistics keyed by engine name.',
  })
  engineStats!: Record<string, ClsiEngineStatsResponseDto>;
}

export class ScratchCleanStatsResponseDto {
  @ApiProperty()
  scannedWorkspaces!: number;

  @ApiProperty()
  cleanedWorkspaces!: number;

  @ApiProperty()
  freedBytes!: number;

  @ApiProperty()
  skippedLocked!: number;
}

export class ScratchGcResponseDto {
  @ApiProperty({ type: ScratchCleanStatsResponseDto })
  staleStats!: ScratchCleanStatsResponseDto;

  @ApiProperty({ type: ScratchCleanStatsResponseDto })
  quotaStats!: ScratchCleanStatsResponseDto;
}

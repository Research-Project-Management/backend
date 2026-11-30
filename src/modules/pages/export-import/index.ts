/**
 * modules/pages/export-import/index.ts
 * Public entry point for the Pages Export, Import & Format Conversion module.
 */

export { ExportDocumentDto, ExportZipQueryDto } from './dto/export.dto';
export { ImportSummaryResponseDto, ImportUrlDto } from './dto/import.dto';
export {
  ArchiveEntryVo,
  ArchiveManifest,
  ImportSummaryVo,
  type ArchiveManifestProps,
  type EntryStorageType,
  type ImportSummaryJson,
  type ImportSummaryProps,
} from './domain/archive.domain';
export {
  ArchiveFileLimitExceededException,
  ArchiveSizeExceededException,
  InvalidZipArchiveException,
  ZipSlipSecurityException,
} from './domain/archive.errors';
export {
  ArchiveTextCodec,
  decodeArchiveTextBuffer,
  trimIncompleteUtf8SampleEnd,
  type ArchiveTextEncoding,
} from './domain/text-encoding.codec';
export {
  isBlockedSsrfUrl,
  isPrivateIpAddress,
} from './domain/ssrf-url.policy';
export {
  ARXIV_ALLOWED_EXTENSIONS,
  MAX_PROJECT_ENTRY_COUNT,
  MAX_SINGLE_FILE_BYTES,
  MAX_UNCOMPRESSED_PROJECT_BYTES,
  classifyEntryStorageType,
  isArxivAllowed,
  isIgnoredSystemArtifactPath,
  isUnsafeArchivePath,
  resolveExportProfile,
  validateExtractedArchiveEntries,
  type ExportProfile,
  type ExportProfileSpec,
} from './domain/archive.policy';
export {
  HydrationPlanner,
  countPosixPathDepth,
  extractLatexTitle,
  inferArchiveMimeType,
  splitNormalizedDocLines,
  type HydrationPlan,
  type HydrationPlanOptions,
  type PlannedHydrationTask,
} from './domain/hydration-planner.domain';
export {
  convertLatexToDocxBuffer,
  convertLatexToHtml,
  convertLatexToMarkdown,
  escapeXml,
  resolveIncludedLatexContent,
  sanitizeLatexUrl,
  transpileLatexDocument,
  unescapeXml,
  type ExportFormattedDocResult,
  type IncludedProjectDoc,
} from './domain/latex-export.domain';
export {
  extractDocxMediaEntries,
  resolveImportFormat,
  transpileDocxEntriesToLatex,
  transpileMarkdownToLatex,
  type SupportedImportFormat,
} from './domain/latex-import.domain';
export type {
  ConvertDocumentInput,
  ExportProjectZipOutput,
  ExportProjectZipStreamOutput,
  ExportableFileEntry,
  HydrateProjectOptions,
  RawZipEntryInput,
  TranspiledProjectResult,
} from './types/archive.types';
export {
  PandocAdapter,
  normalizePandocExportFormat,
  type PandocExportFormat,
  type PandocImportFormat,
} from './adapters/pandoc.adapter';
export { ZipAdapter } from './adapters/zip.adapter';
export { PageProvisioningRepository } from './repositories/page-provisioning.repository';
export { PageArchiveAggregatorAdapter } from './adapters/collector.adapter';
export { PageArchiveHydratorAdapter } from './adapters/hydrator.adapter';
export { ExportService } from './services/export.service';
export { ImportService } from './services/import.service';
export { ConvertService } from './services/convert.service';
export { ExportImportModule } from './export-import.module';

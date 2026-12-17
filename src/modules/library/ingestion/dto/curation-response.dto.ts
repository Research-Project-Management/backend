import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LibraryItemResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';

export class DuplicateClusterItemResponseDto {
  @ApiProperty({ example: 'item-uuid' })
  id!: string;

  @ApiProperty({ example: 'Attention Is All You Need' })
  title!: string;

  @ApiPropertyOptional({ example: 'journalArticle' })
  itemType?: string;

  @ApiPropertyOptional({ example: 'journalArticle' })
  type?: string;

  @ApiPropertyOptional({ example: '10.1000/xyz' })
  doi?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  isbn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  issn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  pmid?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  arxivId?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 2024 })
  year?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  publicationTitle?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  publisher?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  abstract?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  abstractNote?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  url?: string | null;

  @ApiPropertyOptional({ type: [String] })
  authors?: string[];

  @ApiPropertyOptional({ type: [Object] })
  creators?: unknown[];

  @ApiPropertyOptional({ example: 'vaswani2017attention' })
  citationKey?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  collectionId?: string | null;

  @ApiPropertyOptional({ type: [Object] })
  collections?: unknown[];

  @ApiPropertyOptional({ type: [Object] })
  tags?: unknown[];

  @ApiPropertyOptional({ type: [Object] })
  attachments?: unknown[];

  @ApiPropertyOptional({ type: [Object] })
  notes?: unknown[];

  @ApiPropertyOptional({ type: String, nullable: true })
  extra?: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  extraFields?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  metadata?: Record<string, unknown> | null;
}

export class DuplicateClusterResponseDto {
  @ApiProperty({ example: 'doi-10.1000/xyz' })
  clusterId!: string;

  @ApiProperty({ example: 'EXACT_DOI' })
  matchReason!: string;

  @ApiProperty({ example: 0.99 })
  confidence!: number;

  @ApiPropertyOptional({ example: 'item-uuid' })
  recommendedMasterId?: string;

  @ApiProperty({ type: [DuplicateClusterItemResponseDto] })
  items!: DuplicateClusterItemResponseDto[];
}

export class MergeAuditTrailResponseDto {
  @ApiProperty({ example: 'primary-item-uuid' })
  masterItemId!: string;

  @ApiProperty({ type: [String] })
  mergedDuplicateIds!: string[];

  @ApiProperty({ type: [String] })
  matchReasons!: string[];

  @ApiProperty({ type: [String] })
  preservedCitationKeys!: string[];

  @ApiProperty({ example: 1 })
  consolidatedAttachments!: number;

  @ApiProperty({ example: 2 })
  consolidatedNotes!: number;

  @ApiProperty({ example: 3 })
  consolidatedTags!: number;

  @ApiProperty({ example: 1 })
  consolidatedCollections!: number;

  @ApiProperty({ type: [String] })
  backfilledFields!: string[];

  @ApiProperty({ example: '2026-12-16T00:00:00.000Z' })
  timestamp!: string;
}

export class MergeDuplicatesResponseDto {
  @ApiProperty({ type: LibraryItemResponseDto })
  primaryItem!: LibraryItemResponseDto;

  @ApiProperty({ example: 1 })
  mergedCount!: number;

  @ApiProperty({ type: [String] })
  softDeletedItemIds!: string[];

  @ApiProperty({ type: MergeAuditTrailResponseDto })
  audit!: MergeAuditTrailResponseDto;
}

export class BatchMergeResultEntryDto {
  @ApiProperty({ type: LibraryItemResponseDto })
  primaryItem!: LibraryItemResponseDto;

  @ApiProperty({ example: 1 })
  mergedCount!: number;

  @ApiProperty({ type: [String] })
  softDeletedItemIds!: string[];
}

export class FailedMergeGroupEntryDto {
  @ApiProperty({ example: 'item-uuid' })
  primaryItemId!: string;

  @ApiProperty({ example: 'One or more duplicate items not found' })
  error!: string;
}

export class BatchMergeDuplicatesResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 2 })
  mergedGroupCount!: number;

  @ApiProperty({ example: 2 })
  mergedGroups!: number;

  @ApiProperty({ example: 3 })
  totalMergedItems!: number;

  @ApiProperty({ example: 3 })
  mergedItems!: number;

  @ApiProperty({ type: [BatchMergeResultEntryDto] })
  results!: BatchMergeResultEntryDto[];

  @ApiProperty({ type: [FailedMergeGroupEntryDto] })
  failedGroups!: FailedMergeGroupEntryDto[];
}

export class DismissDuplicatesResponseDto {
  @ApiProperty({ example: true })
  dismissed!: boolean;

  @ApiProperty({ type: [String] })
  itemIds!: string[];
}

export class FlaggedQualityItemDto {
  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({ example: 'Draft Paper' })
  title!: string;

  @ApiProperty({ type: [String] })
  issues!: string[];
}

export class QualityHealthReportDto {
  @ApiProperty({ example: 2 })
  missingDoi!: number;

  @ApiProperty({ example: 3 })
  missingAbstract!: number;

  @ApiProperty({ example: 1 })
  missingYear!: number;
}

export class QualityAuditResponseDto {
  @ApiProperty({ example: 50 })
  totalItems!: number;

  @ApiProperty({ example: 42 })
  healthyItems!: number;

  @ApiProperty({ example: 88 })
  averageQualityScore!: number;

  @ApiProperty({ example: 88 })
  healthScorePercentage!: number;

  @ApiProperty({ example: 2 })
  missingDoiCount!: number;

  @ApiProperty({ example: 1 })
  missingYearCount!: number;

  @ApiProperty({ example: 0 })
  missingAuthorsCount!: number;

  @ApiProperty({ example: 3 })
  missingAbstractCount!: number;

  @ApiProperty({ example: 4 })
  missingPdfCount!: number;

  @ApiProperty({ type: [FlaggedQualityItemDto] })
  flaggedItems!: FlaggedQualityItemDto[];

  @ApiProperty({ type: QualityHealthReportDto })
  healthReport!: QualityHealthReportDto;
}

export class IngestionReviewCaseResponseDto {
  @ApiProperty({ example: 'review-uuid' })
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  userId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  projectId?: string | null;

  @ApiProperty({ example: 'run-uuid' })
  ingestionRunId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  targetItemId?: string | null;

  @ApiProperty({ example: 'POSSIBLE_DUPLICATE' })
  reason!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  evidence?: unknown;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  options?: unknown;

  @ApiPropertyOptional({ type: String, nullable: true })
  assignedToId?: string | null;

  @ApiProperty({ example: 'OPEN' })
  status!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  resolution?: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  resolvedAt?: Date | null;
}

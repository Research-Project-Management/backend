import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class FeedSummaryResponseDto {
  @ApiProperty({ example: 'feed-uuid' })
  id!: string;

  @ApiProperty({ example: 'https://arxiv.org/rss/cs.AI' })
  url!: string;

  @ApiProperty({ example: 'arXiv cs.AI Updates' })
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  siteUrl!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  lastFetchedAt!: Date | null;
}

export class FeedSubscriptionResponseDto {
  @ApiProperty({ example: 'sub-uuid' })
  id!: string;

  @ApiProperty({ example: 'space-uuid' })
  spaceId!: string;

  @ApiProperty({ example: 'user-uuid' })
  createdById!: string;

  @ApiProperty({ example: 'user-uuid' })
  userId!: string;

  @ApiProperty({ example: 'feed-uuid' })
  feedId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  customTitle!: string | null;

  @ApiProperty({ example: 30 })
  cleanupReadAfter!: number;

  @ApiProperty({ example: 90 })
  cleanupUnreadAfter!: number;

  @ApiProperty({ type: FeedSummaryResponseDto })
  feed!: FeedSummaryResponseDto;
}

export class FeedSubscriptionsEnvelopeDataDto {
  @ApiProperty({ type: [FeedSubscriptionResponseDto] })
  data!: FeedSubscriptionResponseDto[];
}

export class FeedSubscriptionEnvelopeDataDto {
  @ApiProperty({ type: FeedSubscriptionResponseDto })
  data!: FeedSubscriptionResponseDto;
}

export class OpmlExportPayloadDto {
  @ApiProperty({ example: '<opml version="2.0">...</opml>' })
  opmlXml!: string;

  @ApiProperty({ example: 5 })
  count!: number;
}

export class ExportOpmlResponseDto {
  @ApiProperty({ type: OpmlExportPayloadDto })
  data!: OpmlExportPayloadDto;

  @ApiProperty({ example: '<opml version="2.0">...</opml>' })
  opmlXml!: string;

  @ApiProperty({ example: 5 })
  count!: number;
}

export class OpmlImportInnerResultDto {
  @ApiProperty({ example: 3 })
  importedCount!: number;

  @ApiProperty({ example: 4 })
  totalParsed!: number;

  @ApiProperty({ type: [FeedSubscriptionResponseDto] })
  subscriptions!: FeedSubscriptionResponseDto[];
}

export class ImportOpmlResponseDto {
  @ApiProperty({ type: OpmlImportInnerResultDto })
  data!: OpmlImportInnerResultDto;

  @ApiProperty({ example: 3 })
  importedCount!: number;

  @ApiProperty({ example: 4 })
  totalParsed!: number;

  @ApiProperty({ type: [FeedSubscriptionResponseDto] })
  subscriptions!: FeedSubscriptionResponseDto[];
}

export class FeedItemRecordResponseDto {
  @ApiProperty({ example: 'feed-item-uuid' })
  id!: string;

  @ApiProperty({ example: 'feed-uuid' })
  feedId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  guid?: string | null;

  @ApiProperty({ example: 'Scaling Laws for Neural Language Models' })
  title!: string;

  @ApiProperty({ example: 'https://arxiv.org/abs/2001.08361' })
  url!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  pdfUrl?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  doi?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  arxivId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  primaryCategory?: string | null;

  @ApiPropertyOptional({ type: [String], nullable: true })
  authors?: unknown;

  @ApiPropertyOptional({ type: String, nullable: true })
  abstract?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  license?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  comments?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  metadata?: unknown;

  @ApiPropertyOptional({ type: Date, nullable: true })
  publishedAt?: Date | null;

  @ApiProperty({ example: false })
  isRead!: boolean;

  @ApiPropertyOptional({ type: Date, nullable: true })
  readAt!: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  savedItemId!: string | null;

  @ApiProperty({ example: false })
  isSaved!: boolean;
}

export class FeedItemsPaginationMetaDto {
  @ApiProperty({ example: false })
  hasNextPage!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty({ example: 50 })
  limit!: number;
}

export class GetFeedItemsResponseDto {
  @ApiProperty({ type: [FeedItemRecordResponseDto] })
  data!: FeedItemRecordResponseDto[];

  @ApiProperty({ type: FeedItemsPaginationMetaDto })
  meta!: FeedItemsPaginationMetaDto;

  @ApiProperty({ example: false })
  hasNextPage!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class MarkFeedAllReadResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 12 })
  markedCount!: number;
}

export class FeedActionSuccessResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class CapturedCreatorDto {
  @ApiPropertyOptional({ example: 'John' })
  firstName?: string;

  @ApiProperty({ example: 'Doe' })
  lastName!: string;

  @ApiPropertyOptional({ example: 'John Doe' })
  fullName?: string;

  @ApiPropertyOptional({ example: 'author' })
  creatorType?: string;

  @ApiPropertyOptional({ example: 1 })
  fieldMode?: number;
}

export class ParsedFeedEntryResponseDto {
  @ApiProperty({ example: 'entry-1' })
  id!: string;

  @ApiProperty({ example: 'New AI Method' })
  title!: string;

  @ApiPropertyOptional()
  url?: string;

  @ApiPropertyOptional()
  pdfUrl?: string;

  @ApiPropertyOptional()
  doi?: string;

  @ApiPropertyOptional()
  arxivId?: string;

  @ApiPropertyOptional()
  pmid?: string;

  @ApiPropertyOptional()
  pmcid?: string;

  @ApiPropertyOptional()
  primaryCategory?: string;

  @ApiProperty({ type: [String] })
  authors!: string[];

  @ApiProperty({ type: [CapturedCreatorDto] })
  creators!: CapturedCreatorDto[];

  @ApiPropertyOptional()
  abstract?: string;

  @ApiPropertyOptional()
  publicationTitle?: string;

  @ApiPropertyOptional()
  publicationDate?: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  year?: number | null;

  @ApiProperty({ type: [String] })
  keywords!: string[];

  @ApiProperty({ example: 'journalArticle' })
  itemType!: string;

  @ApiPropertyOptional()
  isRead?: boolean;

  @ApiPropertyOptional()
  isSaved?: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  savedItemId?: string | null;
}

export class ParsedFeedResponseDto {
  @ApiProperty({ enum: ['rss2', 'rss1-rdf', 'atom'], example: 'atom' })
  format!: string;

  @ApiPropertyOptional()
  feedTitle?: string;

  @ApiPropertyOptional()
  feedUrl?: string;

  @ApiPropertyOptional()
  siteUrl?: string;

  @ApiPropertyOptional()
  description?: string;

  @ApiPropertyOptional()
  updatedAt?: string;

  @ApiProperty({ type: [ParsedFeedEntryResponseDto] })
  entries!: ParsedFeedEntryResponseDto[];
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LibraryItemIdentifierDto {
  @ApiPropertyOptional({ type: String })
  id?: string;

  @ApiProperty()
  type!: string;

  @ApiProperty()
  value!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  canonicalUri?: string | null;
}

export class LibraryItemNoteSummaryDto {
  @ApiProperty()
  content!: string;

  @ApiPropertyOptional({ type: String })
  source?: string;
}

export class LibraryItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  shortTitle?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  userId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  projectId?: string | null;

  @ApiProperty()
  version!: number;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  deletedAt?: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  doi?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  isbn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  issn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  pmid?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  pmcid?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  arxivId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  citationKey?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  itemType?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  type?: string | null;

  @ApiPropertyOptional({ type: [String] })
  authors?: string[];

  @ApiPropertyOptional({ type: [String] })
  editors?: string[];

  @ApiPropertyOptional({ type: Number, nullable: true })
  year?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  publicationDate?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  abstract?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  publicationTitle?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  journal?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  publisher?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  volume?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  issue?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  pages?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  citationCount?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  url?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  fileUrl?: string | null;

  @ApiPropertyOptional({ type: [String] })
  tags?: string[];

  @ApiPropertyOptional({ type: [LibraryItemIdentifierDto] })
  identifiers?: LibraryItemIdentifierDto[];

  @ApiPropertyOptional({ type: [LibraryItemNoteSummaryDto] })
  notes?: LibraryItemNoteSummaryDto[];

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  attachments?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: Boolean })
  isRetracted?: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  retractionNature?: string | null;
}

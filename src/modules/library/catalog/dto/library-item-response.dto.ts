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

export class LibraryPermissionsDto {
  @ApiProperty()
  canRead!: boolean;

  @ApiProperty()
  canCreateItem!: boolean;

  @ApiProperty()
  canEditItem!: boolean;

  @ApiProperty()
  canDeleteItem!: boolean;

  @ApiProperty()
  canPurgeItem!: boolean;

  @ApiProperty()
  canManageCollections!: boolean;

  @ApiProperty()
  canImport!: boolean;

  @ApiProperty()
  canExport!: boolean;

  @ApiProperty()
  canAnnotate!: boolean;
}

export class LibraryScopeAccessResponseDto {
  @ApiProperty({ enum: ['personal', 'project'] })
  scope!: 'personal' | 'project';

  @ApiProperty({ enum: ['owner', 'coordinator', 'contributor', 'reviewer'] })
  role!: 'owner' | 'coordinator' | 'contributor' | 'reviewer';

  @ApiProperty({ type: LibraryPermissionsDto })
  permissions!: LibraryPermissionsDto;
}

export class LibraryItemCountsResponseDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  unfiled!: number;

  @ApiProperty()
  starred!: number;

  @ApiProperty()
  trash!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  itemTypes!: Record<string, number>;

  @ApiProperty({ enum: ['owner', 'coordinator', 'contributor', 'reviewer'] })
  role!: 'owner' | 'coordinator' | 'contributor' | 'reviewer';

  @ApiProperty({ type: LibraryPermissionsDto })
  permissions!: LibraryPermissionsDto;
}

export class LibraryImportItemsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  importedCount!: number;
}

export class LibraryItemCollectionsEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  count!: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  collections!: Array<Record<string, unknown>>;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  data!: Array<Record<string, unknown>>;
}

export class LibraryMetadataSourceItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  sourceProvider!: string;

  @ApiProperty({ type: String, nullable: true })
  sourceUri!: string | null;

  @ApiProperty({ type: String, nullable: true })
  format!: string | null;

  @ApiProperty({ type: Date })
  fetchedAt!: Date;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: 'object', additionalProperties: true })
  rawPayload!: Record<string, unknown>;
}

export class LibraryMetadataSourcesResponseDto {
  @ApiProperty({ format: 'uuid' })
  itemId!: string;

  @ApiProperty()
  count!: number;

  @ApiProperty({ type: [LibraryMetadataSourceItemDto] })
  sources!: LibraryMetadataSourceItemDto[];
}

export class LibraryDeleteItemResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  deleted!: boolean;

  @ApiProperty({ format: 'uuid' })
  id!: string;
}

export class LibraryRestoreItemEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: LibraryItemResponseDto })
  data!: LibraryItemResponseDto;

  @ApiProperty({ type: LibraryItemResponseDto })
  item!: LibraryItemResponseDto;
}

export class LibraryPurgeItemResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  purged!: boolean;

  @ApiProperty({ format: 'uuid' })
  id!: string;
}

export class LibraryBulkPurgeResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  purgedCount!: number;

  @ApiProperty({ type: [String] })
  succeededIds!: string[];

  @ApiProperty({ type: [String] })
  failedIds!: string[];
}

export class LibraryBulkTrashResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  trashedCount!: number;

  @ApiProperty({ type: [String] })
  succeededIds!: string[];

  @ApiProperty({ type: [String] })
  failedIds!: string[];
}

export class LibraryBulkRestoreResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  restoredCount!: number;

  @ApiProperty({ type: [String] })
  succeededIds!: string[];

  @ApiProperty({ type: [String] })
  failedIds!: string[];
}

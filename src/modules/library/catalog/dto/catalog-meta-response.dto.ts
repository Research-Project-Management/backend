import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  LibraryItemCountsResponseDto,
  LibraryItemResponseDto,
  LibraryPermissionsDto,
} from './library-item-response.dto';

export class ReadingStateResponseDto {
  @ApiPropertyOptional({ type: Boolean })
  isStarred?: boolean;

  @ApiProperty({ enum: ['unread', 'reading', 'completed'] })
  readStatus!: 'unread' | 'reading' | 'completed';

  @ApiProperty()
  rating!: number;

  @ApiProperty()
  currentPage!: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  scrollPosition!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  lastActiveAttachmentId?: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastOpenedAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastReadAt!: string | null;
}

export class LibraryTypesListEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  schemaVersion!: string;

  @ApiProperty()
  count!: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  itemTypes!: Array<Record<string, unknown>>;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  data!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  baseFieldMappings!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  creatorRoles!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  cslTypeMap!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  cslFieldMap!: Record<string, unknown>;
}

export class LibrarySchemaSnapshotEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  data!: Record<string, unknown>;
}

export class LibraryItemTypeDefEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  itemType!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  data!: Record<string, unknown>;
}

export class LibraryValidatePayloadResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty()
  valid!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  sanitizedItem!: Record<string, unknown>;

  @ApiProperty({ type: [String] })
  warnings!: string[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  demotedToExtra!: Record<string, unknown>;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  creatorChanges!: Array<Record<string, unknown>>;
}

export class LibrarySyncVersionSnapshotDto {
  @ApiProperty()
  version!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  scope!: string;

  @ApiProperty()
  spaceId!: string;
}

export class LibraryBootstrapDataDto {
  @ApiProperty({ enum: ['project', 'personal'] })
  scope!: 'project' | 'personal';

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiPropertyOptional({ type: Boolean })
  degraded?: boolean;

  @ApiPropertyOptional({ type: [String] })
  degradedBranches?: string[];

  @ApiPropertyOptional({ type: LibraryItemCountsResponseDto })
  counts?: LibraryItemCountsResponseDto;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  collections?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  savedSearches?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  tags?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: LibrarySyncVersionSnapshotDto })
  syncVersion?: LibrarySyncVersionSnapshotDto;

  @ApiProperty({ type: 'object', additionalProperties: true })
  itemTypes!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  feedSubscriptions?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: [LibraryItemResponseDto] })
  items?: LibraryItemResponseDto[];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  pagination?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  meta?: Record<string, unknown>;
}

export class LibraryBootstrapEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: LibraryBootstrapDataDto, nullable: true })
  data!: LibraryBootstrapDataDto | null;

  @ApiProperty()
  timestamp!: string;
}

export class ReaderBootstrapResponseDto {
  @ApiProperty({ enum: ['project', 'personal'] })
  scope!: 'project' | 'personal';

  @ApiProperty()
  spaceId!: string;

  @ApiPropertyOptional({ type: Boolean })
  degraded?: boolean;

  @ApiPropertyOptional({ type: [String] })
  degradedBranches?: string[];

  @ApiProperty({ type: LibraryItemResponseDto })
  item!: LibraryItemResponseDto;

  @ApiProperty({ type: String, nullable: true })
  activeAttachmentId!: string | null;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  annotations!: Array<Record<string, unknown>>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  fulltext!: Record<string, unknown> | null;

  @ApiProperty({ type: ReadingStateResponseDto })
  readingState!: ReadingStateResponseDto;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  relations!: Array<Record<string, unknown>>;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  notes!: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: String })
  role?: string;

  @ApiPropertyOptional({ type: LibraryPermissionsDto })
  permissions?: LibraryPermissionsDto;
}

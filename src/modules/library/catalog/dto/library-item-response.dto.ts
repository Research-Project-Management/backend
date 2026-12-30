import { ApiProperty } from '@nestjs/swagger';
export {
  LibraryItemIdentifierDto,
  LibraryItemNoteSummaryDto,
  LibraryItemResponseDto,
} from '@/modules/library/core/dto/library-item-response.dto';
import { LibraryItemResponseDto } from '@/modules/library/core/dto/library-item-response.dto';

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
  spaceType!: 'personal' | 'project';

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

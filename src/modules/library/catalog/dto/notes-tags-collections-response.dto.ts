import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LibraryNoteResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  itemId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  title?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  contentMd?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  contentJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: [String] })
  tags?: string[];

  @ApiPropertyOptional({ type: Number })
  version?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  createdById?: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  deletedAt?: Date | null;
}

export class ExtractNotesResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  noteId?: string;

  @ApiProperty()
  totalExtracted!: number;

  @ApiPropertyOptional({ type: Number })
  addedCount?: number;

  @ApiPropertyOptional({ type: LibraryNoteResponseDto })
  literatureNote?: LibraryNoteResponseDto;
}

export class DeleteNoteSuccessResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;
}

export class LibraryTagResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  color?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  type?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  shortcut?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiPropertyOptional({ type: Number })
  version?: number;

  @ApiPropertyOptional({ type: Date })
  createdAt?: Date;

  @ApiPropertyOptional({ type: Date })
  updatedAt?: Date;
}

export class TagListResponseDto {
  @ApiProperty({ type: [LibraryTagResponseDto] })
  tags!: LibraryTagResponseDto[];

  @ApiProperty()
  total!: number;
}

export class TagItemResponseDto {
  @ApiProperty({ type: LibraryTagResponseDto })
  tag!: LibraryTagResponseDto;
}

export class SplitTagResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: [LibraryTagResponseDto] })
  tags!: LibraryTagResponseDto[];

  @ApiProperty()
  count!: number;
}

export class DeleteAutomaticTagsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  count!: number;
}

export class LibraryTagSuccessResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class LibraryCollectionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  color?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  icon?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiPropertyOptional({ type: Number })
  itemCount?: number;

  @ApiPropertyOptional({ type: Number })
  recursiveItemCount?: number;

  @ApiPropertyOptional({ type: Number })
  orderIndex?: number;

  @ApiPropertyOptional({ type: Date })
  createdAt?: Date;

  @ApiPropertyOptional({ type: Date })
  updatedAt?: Date;
}

export class CollectionTreeNodeResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  color?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  icon?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentId?: string | null;

  @ApiProperty()
  itemCount!: number;

  @ApiPropertyOptional({ type: Number })
  recursiveItemCount?: number;

  @ApiProperty({ type: () => [CollectionTreeNodeResponseDto] })
  children!: CollectionTreeNodeResponseDto[];
}

export class CollectionListResponseDto {
  @ApiProperty({ type: [LibraryCollectionResponseDto] })
  collections!: LibraryCollectionResponseDto[];

  @ApiProperty()
  total!: number;
}

export class CollectionTreeResponseDto {
  @ApiProperty({ type: [CollectionTreeNodeResponseDto] })
  tree!: CollectionTreeNodeResponseDto[];
}

export class SingleCollectionResponseDto {
  @ApiProperty({ type: LibraryCollectionResponseDto })
  collection!: LibraryCollectionResponseDto;
}

export class ReorderCollectionsResponseDto {
  @ApiProperty({ type: [LibraryCollectionResponseDto] })
  collections!: LibraryCollectionResponseDto[];
}

export class CopyCollectionResponseDto {
  @ApiProperty({ type: LibraryCollectionResponseDto })
  collection!: LibraryCollectionResponseDto;

  @ApiProperty()
  copiedCount!: number;
}

export class MoveCollectionItemsResponseDto {
  @ApiPropertyOptional({ type: Boolean })
  success?: boolean;

  @ApiPropertyOptional({ type: String })
  message?: string;

  @ApiProperty()
  count!: number;

  @ApiProperty({ type: String, nullable: true })
  targetCollectionId!: string | null;
}

export class CollectionMutationCountResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  count!: number;
}

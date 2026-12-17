import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LibraryItemResponseDto } from './library-item-response.dto';

export class SavedSearchResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  icon?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  color?: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  conditions!: Record<string, unknown>;

  @ApiPropertyOptional({ type: String, nullable: true })
  conjunction?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  sortBy?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  sortOrder?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  isPinned?: boolean;

  @ApiPropertyOptional({ type: Number })
  cachedCount?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiPropertyOptional({ type: Date })
  createdAt?: Date;

  @ApiPropertyOptional({ type: Date })
  updatedAt?: Date;
}

export class SavedSearchPreviewResponseDto {
  @ApiProperty()
  count!: number;

  @ApiProperty({ type: [LibraryItemResponseDto] })
  sampleItems!: LibraryItemResponseDto[];
}

export class ExecuteSavedSearchMetaDto {
  @ApiProperty()
  totalCount!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  cursor?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  hasNextPage?: boolean;
}

export class ExecuteSavedSearchResponseDto {
  @ApiProperty({ type: SavedSearchResponseDto })
  savedSearch!: SavedSearchResponseDto;

  @ApiProperty({ type: [LibraryItemResponseDto] })
  items!: LibraryItemResponseDto[];

  @ApiProperty({ type: ExecuteSavedSearchMetaDto })
  meta!: ExecuteSavedSearchMetaDto;
}

export class DeleteSavedSearchResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class ParsedBibliographicReferenceDto {
  @ApiPropertyOptional({ type: String })
  id?: string;

  @ApiPropertyOptional({ type: String })
  title?: string;

  @ApiProperty({ type: [String] })
  authors!: string[];

  @ApiPropertyOptional({ type: Number })
  year?: number;

  @ApiPropertyOptional({ type: String })
  journal?: string;

  @ApiPropertyOptional({ type: String })
  volume?: string;

  @ApiPropertyOptional({ type: String })
  issue?: string;

  @ApiPropertyOptional({ type: String })
  pages?: string;

  @ApiPropertyOptional({ type: String })
  doi?: string;

  @ApiPropertyOptional({ type: String })
  arxivId?: string;

  @ApiPropertyOptional({ type: String })
  rawCitation?: string;
}

export class ParseCitationsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  count!: number;

  @ApiProperty({ type: [ParsedBibliographicReferenceDto] })
  references!: ParsedBibliographicReferenceDto[];

  @ApiProperty({ type: [ParsedBibliographicReferenceDto] })
  citations!: ParsedBibliographicReferenceDto[];
}

export class ItemFulltextEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  data?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String] })
  sections?: unknown[];

  @ApiPropertyOptional({ type: String, nullable: true })
  fullText?: string | null;
}

export class ReindexItemResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  message!: string;

  @ApiProperty({ format: 'uuid' })
  itemId!: string;
}

export class TypeConversionPreviewEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true })
  preview!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  data!: Record<string, unknown>;
}

export class TypeConversionResultEnvelopeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: LibraryItemResponseDto })
  data!: LibraryItemResponseDto;

  @ApiProperty({ type: LibraryItemResponseDto })
  item!: LibraryItemResponseDto;

  @ApiProperty({ type: 'object', additionalProperties: true })
  conversionReport!: Record<string, unknown>;
}

export class ItemRelationsResponseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  relatedItems!: Array<Record<string, unknown>>;

  @ApiProperty()
  total!: number;
}

export class LinkItemsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  link!: Record<string, unknown> | null;

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  links!: Array<Record<string, unknown>>;

  @ApiProperty()
  totalLinked!: number;

  @ApiProperty()
  message!: string;
}

export class UnlinkItemsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: true })
  unlinked!: boolean;
}

export class ItemEnvelopeMutationResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: LibraryItemResponseDto })
  data!: LibraryItemResponseDto;

  @ApiProperty({ type: LibraryItemResponseDto })
  item!: LibraryItemResponseDto;
}

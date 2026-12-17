import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LibraryItemResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';

export class SearchFacetsResponseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { journalArticle: 12 },
  })
  itemTypes!: Record<string, number>;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { '2024': 5 },
  })
  years!: Record<number, number>;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { ml: 4 },
  })
  tags!: Record<string, number>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  collections?: Record<string, number>;
}

export class SearchItemsMetaDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: 'cursor-123' })
  cursor?: string | null;

  @ApiProperty({ example: false })
  hasNextPage!: boolean;

  @ApiProperty({ example: 20 })
  pageCount!: number;

  @ApiProperty({ example: 42 })
  totalCount!: number;
}

export class SearchItemsResponseDto {
  @ApiProperty({ type: [LibraryItemResponseDto] })
  items!: LibraryItemResponseDto[];

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ type: SearchFacetsResponseDto })
  facets!: SearchFacetsResponseDto;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'cursor-123' })
  nextCursor!: string | null;

  @ApiProperty({ type: SearchItemsMetaDto })
  meta!: SearchItemsMetaDto;
}

export class PageAnchorMatchResponseDto {
  @ApiProperty({ example: 'attachment-uuid' })
  attachmentId!: string;

  @ApiProperty({ example: 3 })
  pageIndex!: number;

  @ApiProperty({ example: '...matched context snippet...' })
  snippet!: string;

  @ApiProperty({ example: 120 })
  charOffsetStart!: number;

  @ApiProperty({ example: 145 })
  charOffsetEnd!: number;

  @ApiProperty({ example: '...matched context snippet...' })
  text!: string;

  @ApiProperty({ example: 120 })
  startOffset!: number;

  @ApiProperty({ example: 145 })
  endOffset!: number;
}

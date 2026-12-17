import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AnnotationRectDto {
  @ApiProperty({ example: 100 })
  x1!: number;

  @ApiProperty({ example: 200 })
  y1!: number;

  @ApiProperty({ example: 300 })
  x2!: number;

  @ApiProperty({ example: 220 })
  y2!: number;

  @ApiPropertyOptional({ example: 200 })
  width?: number;

  @ApiPropertyOptional({ example: 20 })
  height?: number;
}

export class AnnotationResponseDto {
  @ApiProperty({ example: 'ann-uuid' })
  id!: string;

  @ApiProperty({ example: 'att-uuid' })
  attachmentId!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'item-uuid' })
  itemId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'file-uuid' })
  imageFileId?: string | null;

  @ApiProperty({
    enum: [
      'highlight',
      'underline',
      'strike',
      'note',
      'rect',
      'text',
      'image',
      'ink',
    ],
    example: 'highlight',
  })
  type!: string;

  @ApiProperty({ example: 0 })
  pageIndex!: number;

  @ApiPropertyOptional({ type: String, nullable: true, example: '1' })
  pageLabel?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '00001|000100',
  })
  annotationSortIndex?: string | null;

  @ApiProperty({ example: '#ffeb3b' })
  color!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  quoteText?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  text?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  comment?: string | null;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  rectCoords?: unknown;

  @ApiPropertyOptional({ type: [AnnotationRectDto] })
  rects?: AnnotationRectDto[];

  @ApiPropertyOptional({ example: 'user-uuid' })
  authorId?: string;

  @ApiPropertyOptional({ example: 'user-uuid' })
  createdById?: string;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiPropertyOptional({ type: Date, nullable: true })
  deletedAt?: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class DeleteAnnotationResponseDto {
  @ApiProperty({ example: 'ann-uuid' })
  id!: string;

  @ApiProperty({ example: true })
  deleted!: boolean;
}

export class BatchAnnotationsResponseDto {
  @ApiProperty({ type: [AnnotationResponseDto] })
  created!: AnnotationResponseDto[];

  @ApiProperty({ type: [AnnotationResponseDto] })
  updated!: AnnotationResponseDto[];

  @ApiProperty({ type: [String] })
  deleted!: string[];
}

export class ImportAnnotationsResponseDto {
  @ApiProperty({ example: 5 })
  imported!: number;

  @ApiProperty({ example: 5 })
  importedCount!: number;

  @ApiProperty({ example: 6 })
  totalFound!: number;

  @ApiProperty({ example: 12 })
  pagesScanned!: number;
}

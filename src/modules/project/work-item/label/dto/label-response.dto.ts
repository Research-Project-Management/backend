import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SpaceLabelItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  createdById!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '#3b82f6' })
  color!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ example: 'work_item' })
  type!: string;

  @ApiProperty({ example: 65535 })
  sortOrder!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  parentId!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: () => [SpaceLabelItemDto] })
  children?: SpaceLabelItemDto[];
}

export class LabelListResponseDto {
  @ApiProperty({ type: [SpaceLabelItemDto] })
  labels!: SpaceLabelItemDto[];
}

export class LabelDetailResponseDto {
  @ApiProperty({ type: SpaceLabelItemDto })
  label!: SpaceLabelItemDto;
}

export class DeleteLabelResponseDto {
  @ApiProperty({ example: 'Label deleted successfully' })
  message!: string;

  @ApiPropertyOptional({ type: String })
  labelId?: string;
}

export class LabelMessageResponseDto {
  @ApiProperty({ example: 'Labels reordered successfully' })
  message!: string;
}

export class ImportLabelsResponseDto {
  @ApiProperty({ example: 3 })
  created!: number;

  @ApiProperty({ example: 1 })
  skipped!: number;

  @ApiProperty({ example: 0 })
  failed!: number;

  @ApiProperty({ type: [SpaceLabelItemDto] })
  labels!: SpaceLabelItemDto[];
}

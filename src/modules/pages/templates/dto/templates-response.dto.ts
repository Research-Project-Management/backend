import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class TemplateFileViewResponseDto {
  @ApiProperty()
  path!: string;

  @ApiProperty({ enum: ['DOC', 'FILE'] })
  type!: 'DOC' | 'FILE';

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiPropertyOptional({ type: String })
  content?: string;
}

export class TemplateSummaryResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  category!: string;

  @ApiProperty({ type: String, nullable: true })
  scope!: string | null;

  @ApiProperty()
  isCustom!: boolean;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty()
  compiler!: string;

  @ApiProperty()
  texlive!: string;

  @ApiProperty()
  mainFile!: string;

  @ApiProperty({ type: String, nullable: true })
  author!: string | null;

  @ApiProperty({ type: String, nullable: true })
  thumbnail!: string | null;

  @ApiProperty()
  fileCount!: number;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiProperty({ type: String, nullable: true })
  spaceId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  sourcePageId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  createdById!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class TemplateDetailResponseDto extends TemplateSummaryResponseDto {
  @ApiProperty({ type: [TemplateFileViewResponseDto] })
  files!: TemplateFileViewResponseDto[];
}

export class BrowseTemplatesResponseDto {
  @ApiProperty({ type: [TemplateSummaryResponseDto] })
  templates!: TemplateSummaryResponseDto[];

  @ApiProperty()
  total!: number;
}

export class DeleteTemplateResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class InstantiateTemplateResponseDto {
  @ApiProperty({ format: 'uuid' })
  pageId!: string;

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty()
  isPersonal!: boolean;

  @ApiProperty({ format: 'uuid' })
  rootDocId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  compiler!: string;

  @ApiProperty()
  texlive!: string;

  @ApiProperty()
  mainFile!: string;

  @ApiProperty()
  createdDocs!: number;

  @ApiProperty()
  createdFiles!: number;
}

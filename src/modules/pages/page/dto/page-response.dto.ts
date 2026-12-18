import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class PageLabelResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '#3b82f6' })
  color!: string;
}

export class PageAuthorResponseDto {
  @ApiPropertyOptional({ type: String })
  id?: string;

  @ApiProperty({ example: 'Author' })
  name!: string;
}

export class PageMainFileResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ example: 'main.tex' })
  title!: string;
}

export class PageSummaryResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty({ example: 'draft' })
  status!: string;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiPropertyOptional({ type: String })
  compiler?: string;

  @ApiPropertyOptional({ type: String })
  texlive?: string;

  @ApiPropertyOptional({ type: String })
  spellLang?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  rootDocId?: string | null;

  @ApiPropertyOptional({ type: String })
  thumbnail?: string;

  @ApiPropertyOptional({ type: String })
  pdfThumbnail?: string;

  @ApiPropertyOptional({ type: String })
  spaceId?: string;

  @ApiProperty({ type: PageAuthorResponseDto })
  author!: PageAuthorResponseDto;

  @ApiProperty({ type: [PageLabelResponseDto] })
  labels!: PageLabelResponseDto[];

  @ApiProperty({ type: PageMainFileResponseDto })
  mainFile!: PageMainFileResponseDto;

  @ApiProperty()
  mainFileId!: string;

  @ApiProperty()
  rootPageId!: string;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ example: 1 })
  rev!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class PageListResponseDto {
  @ApiProperty({ type: [PageSummaryResponseDto] })
  pages!: PageSummaryResponseDto[];

  @ApiProperty({ example: 0 })
  total!: number;

  @ApiProperty()
  isEmpty!: boolean;
}

export class PageFavoriteIdsResponseDto {
  @ApiProperty({ type: [String] })
  pageIds!: string[];
}

export class PageFavoriteResponseDto {
  @ApiProperty()
  pageId!: string;

  @ApiProperty()
  isFavorite!: boolean;
}

export class PagePinIdsResponseDto {
  @ApiProperty({ type: [String] })
  pageIds!: string[];
}

export class PagePinResponseDto {
  @ApiProperty()
  pageId!: string;

  @ApiProperty()
  isPinned!: boolean;
}

export class PageMetadataDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ example: 'draft' })
  status!: string;

  @ApiProperty({ example: 'pdflatex' })
  compiler!: string;

  @ApiProperty({ example: '2025' })
  texlive!: string;

  @ApiProperty({ example: 'en_US' })
  spellLang!: string;

  @ApiProperty({ type: String, nullable: true })
  rootDocId!: string | null;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class UpdatePageMetadataResponseDto {
  @ApiProperty({ type: PageMetadataDto })
  page!: PageMetadataDto;
}

export class PageThumbnailDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  pdfThumbnail!: string;
}

export class UpdatePageThumbnailResponseDto {
  @ApiProperty({ type: PageThumbnailDto })
  page!: PageThumbnailDto;
}

export class PageFileResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  nodeId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  path!: string;

  @ApiPropertyOptional()
  isRootDoc?: boolean;

  @ApiPropertyOptional()
  content?: string;

  @ApiProperty({ example: 'file' })
  type!: string;

  @ApiPropertyOptional({ example: 0 })
  size?: number;

  @ApiPropertyOptional()
  pageId?: string;

  @ApiPropertyOptional({ type: String })
  fileId?: string;

  @ApiPropertyOptional({ type: Number })
  sizeBytes?: number;

  @ApiPropertyOptional({ type: String })
  mimeType?: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class PageFileListResponseDto {
  @ApiProperty({ type: [PageFileResponseDto] })
  files!: PageFileResponseDto[];
}

export class CreatePageFileResponseDto {
  @ApiProperty({ type: PageFileResponseDto })
  file!: PageFileResponseDto;
}

export class DeletedPageFileResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  pageId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  path?: string | null;

  @ApiProperty({ enum: ['DOC', 'FILE'] })
  type!: string;

  @ApiPropertyOptional({ type: Number })
  size?: number;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class DeletedPageFileListResponseDto {
  @ApiProperty({ type: [DeletedPageFileResponseDto] })
  files!: DeletedPageFileResponseDto[];
}

export class TrashPageResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ example: 'draft' })
  status!: string;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiPropertyOptional({ type: String })
  thumbnail?: string;

  @ApiPropertyOptional({ type: String })
  pdfThumbnail?: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: PageAuthorResponseDto })
  author!: PageAuthorResponseDto;

  @ApiProperty({ type: [PageLabelResponseDto] })
  labels!: PageLabelResponseDto[];

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deletedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class TrashPageListResponseDto {
  @ApiProperty({ type: [TrashPageResponseDto] })
  pages!: TrashPageResponseDto[];

  @ApiProperty({ example: 0 })
  total!: number;
}

export class PageSuccessResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class PurgePageResponseDto extends PageSuccessResponseDto {
  @ApiProperty()
  purgedPageId!: string;
}

export class RestoredPageDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  title?: string | null;

  @ApiPropertyOptional({ type: String })
  documentType?: string;

  @ApiPropertyOptional({ type: String })
  content?: string;
}

export class RestorePageResponseDto extends PageSuccessResponseDto {
  @ApiProperty({ type: RestoredPageDto })
  page!: RestoredPageDto;
}

export class CreatedPageDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional()
  description?: string;

  @ApiProperty()
  content!: string;

  @ApiProperty({ example: 'draft' })
  status!: string;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiPropertyOptional({ type: [PageLabelResponseDto] })
  labels?: PageLabelResponseDto[];

  @ApiProperty({ type: PageMainFileResponseDto })
  mainFile!: PageMainFileResponseDto;

  @ApiProperty()
  mainFileId!: string;

  @ApiProperty()
  rootPageId!: string;

  @ApiPropertyOptional({ example: 1 })
  version?: number;

  @ApiPropertyOptional({ example: 1 })
  rev?: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class CreatePageResponseDto {
  @ApiProperty({ type: CreatedPageDto })
  page!: CreatedPageDto;

  @ApiProperty({ type: PageMainFileResponseDto })
  mainFile!: PageMainFileResponseDto;

  @ApiProperty()
  rootPageId!: string;

  @ApiProperty()
  mainFileId!: string;
}

export class PageLabelsResponseDto {
  @ApiProperty({ type: [PageLabelResponseDto] })
  labels!: PageLabelResponseDto[];
}

/** Document payload returned by `GET /pages/docs/:pageId` (docstore record + page view). */
export class PageDocumentViewDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty({ example: 'ready' })
  status!: string;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  pageId!: string;

  @ApiProperty({ type: PageMainFileResponseDto })
  mainFile!: PageMainFileResponseDto;

  @ApiProperty()
  mainFileId!: string;

  @ApiProperty()
  rootPageId!: string;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ example: 1 })
  rev!: number;

  @ApiProperty({ type: String, nullable: true })
  hash!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  sizeBytes?: number | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class PageDocumentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String })
  _id?: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  pageId!: string;

  @ApiPropertyOptional({ type: String })
  path?: string;

  @ApiProperty({ type: [String] })
  lines!: string[];

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ example: 1 })
  rev!: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Free-form ranges (comments, tracked changes, metadata).',
  })
  ranges?: Record<string, unknown>;

  @ApiPropertyOptional({ type: String, nullable: true })
  hash?: string | null;

  @ApiProperty({ type: PageDocumentViewDto })
  page!: PageDocumentViewDto;
}

export class UpdatedPageContentDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiPropertyOptional()
  content?: string;

  @ApiProperty({ example: 'ready' })
  status!: string;

  @ApiProperty({ example: 'manuscript' })
  documentType?: string | null;

  @ApiPropertyOptional({ type: String })
  spaceId?: string;

  @ApiPropertyOptional({ example: 1 })
  version?: number;

  @ApiPropertyOptional({ example: 1 })
  rev?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  hash?: string | null;

  @ApiPropertyOptional({ type: String })
  compiler?: string;

  @ApiPropertyOptional({ type: String })
  texlive?: string;

  @ApiPropertyOptional({ type: String })
  spellLang?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  rootDocId?: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

/** Result of `PUT /pages/docs/:pageId` (content write, or metadata-only update). */
export class UpdatePageContentResponseDto {
  @ApiProperty({ type: UpdatedPageContentDto })
  page!: UpdatedPageContentDto;

  @ApiPropertyOptional({ type: Number })
  rev?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  hash?: string | null;

  @ApiPropertyOptional({
    description: 'Whether the live collaboration session was synced.',
  })
  liveSessionSynced?: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Docstore update result (doc record) for content writes.',
  })
  doc?: Record<string, unknown>;
}

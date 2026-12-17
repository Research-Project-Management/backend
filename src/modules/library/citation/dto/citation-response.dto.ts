import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CitationStyleSummaryResponseDto {
  @ApiProperty({ example: 'apa-7th' })
  id!: string;

  @ApiProperty({ example: 'American Psychological Association 7th edition' })
  name!: string;

  @ApiPropertyOptional({ example: 'APA 7th' })
  shortTitle?: string;

  @ApiProperty({
    enum: ['author-date', 'numeric', 'label', 'raw'],
    example: 'author-date',
  })
  category!: 'author-date' | 'numeric' | 'label' | 'raw';

  @ApiPropertyOptional({ example: true })
  isPrimary?: boolean;
}

export class CslStyleMetadataResponseDto {
  @ApiProperty({ example: 'apa-7th' })
  id!: string;

  @ApiProperty({ example: 'apa' })
  name!: string;

  @ApiProperty({
    example: 'American Psychological Association 7th edition (APA)',
  })
  title!: string;

  @ApiPropertyOptional({ example: 'APA' })
  titleShort?: string;

  @ApiProperty({
    enum: ['author-date', 'numeric', 'label', 'note', 'raw'],
    example: 'author-date',
  })
  category!: 'author-date' | 'numeric' | 'label' | 'note' | 'raw';

  @ApiPropertyOptional({ type: [String] })
  fields?: string[];

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00Z' })
  updated?: string;

  @ApiPropertyOptional({ example: false })
  isCustom?: boolean;
}

export class SearchCitationStylesResponseDto {
  @ApiProperty({ example: 10 })
  total!: number;

  @ApiProperty({ type: [CslStyleMetadataResponseDto] })
  styles!: CslStyleMetadataResponseDto[];
}

export class FormattedCitationResponseDto {
  @ApiPropertyOptional({ example: 'apa-7th' })
  styleId?: string;

  @ApiPropertyOptional({ example: 'apa-7th' })
  style?: string;

  @ApiPropertyOptional({ example: 'item-uuid' })
  itemId?: string;

  @ApiPropertyOptional({ example: '(Smith, 2024)' })
  formattedText?: string;

  @ApiPropertyOptional({ example: '(Smith, 2024)' })
  inText?: string;

  @ApiProperty({ example: 'Smith, J. (2024). Title. Journal.' })
  bibliography!: string;

  @ApiPropertyOptional({
    example: '<div class="csl-entry">Smith, J. (2024)...</div>',
  })
  bibliographyHtml?: string;

  @ApiPropertyOptional({ example: 'csl-engine' })
  source?: string;

  @ApiPropertyOptional({
    example: '<div class="csl-entry">Smith, J. (2024)...</div>',
  })
  html?: string;
}

export class BatchCitationEntryDto {
  @ApiPropertyOptional({ example: 'item-uuid' })
  id?: string;

  @ApiProperty({ example: '(Smith, 2024)' })
  inText!: string;

  @ApiProperty({ example: 'Smith, J. (2024). Title. Journal.' })
  bibliography!: string;

  @ApiPropertyOptional({
    example: '<div class="csl-entry">Smith, J. (2024)...</div>',
  })
  bibliographyHtml?: string;
}

export class FormatCitationBatchResponseDto {
  @ApiProperty({ example: 'apa-7th' })
  styleId!: string;

  @ApiProperty({ example: '(Smith, 2024; Doe, 2023)' })
  combinedInText!: string;

  @ApiProperty({ example: 'Smith, J. (2024)...\nDoe, J. (2023)...' })
  bibliographyText!: string;

  @ApiPropertyOptional({
    example: '<div class="csl-bib-body">...</div>',
  })
  bibliographyHtml?: string;

  @ApiProperty({ type: [BatchCitationEntryDto] })
  citations!: BatchCitationEntryDto[];
}

export class BatchItemCitationEntryDto {
  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({ type: FormattedCitationResponseDto })
  citation!: FormattedCitationResponseDto;
}

export class FormatItemBatchResponseDto {
  @ApiProperty({ example: 'apa-7th' })
  style!: string;

  @ApiProperty({ example: 2 })
  total!: number;

  @ApiProperty({ example: '(Smith, 2024; Doe, 2023)' })
  combinedInText!: string;

  @ApiProperty({ example: 'Smith, J. (2024)...\nDoe, J. (2023)...' })
  bibliographyText!: string;

  @ApiPropertyOptional({
    example: '<div class="csl-bib-body">...</div>',
  })
  bibliographyHtml?: string;

  @ApiProperty({ type: [BatchItemCitationEntryDto] })
  citations!: BatchItemCitationEntryDto[];
}

export class ReferenceCreatorResponseDto {
  @ApiPropertyOptional({ example: 'author' })
  creatorType?: string;

  @ApiPropertyOptional({ example: 'John Smith' })
  name?: string;

  @ApiPropertyOptional({ example: 'John' })
  firstName?: string;

  @ApiPropertyOptional({ example: 'Smith' })
  lastName?: string;
}

export class ReferenceDataResponseDto {
  @ApiPropertyOptional({ example: '10.1000/xyz123' })
  doi?: string;

  @ApiProperty({ example: 'Deep Learning in Science' })
  title!: string;

  @ApiPropertyOptional({ type: [String] })
  authors?: string[];

  @ApiPropertyOptional({ type: [ReferenceCreatorResponseDto] })
  creators?: ReferenceCreatorResponseDto[];

  @ApiPropertyOptional({ example: 2024 })
  year?: number | string;

  @ApiPropertyOptional({ example: 'Nature' })
  journal?: string;

  @ApiPropertyOptional({ example: 'Nature' })
  publicationTitle?: string;

  @ApiPropertyOptional({ example: '2024-05-01' })
  publicationDate?: string;

  @ApiPropertyOptional({ example: 'Springer Nature' })
  publisher?: string;

  @ApiPropertyOptional({ example: '629' })
  volume?: string;

  @ApiPropertyOptional({ example: '8010' })
  issue?: string;

  @ApiPropertyOptional({ example: '10-20' })
  pages?: string;

  @ApiPropertyOptional({ example: '0028-0836' })
  issn?: string;

  @ApiPropertyOptional({ example: '978-3-16-148410-0' })
  isbn?: string;

  @ApiPropertyOptional({ example: '2401.12345' })
  arxivId?: string;

  @ApiPropertyOptional({ example: '38123456' })
  pmid?: string;

  @ApiPropertyOptional({ example: 'PMC10812345' })
  pmcid?: string;

  @ApiPropertyOptional({ example: 'https://doi.org/10.1000/xyz123' })
  url?: string;

  @ApiPropertyOptional({ example: 'https://arxiv.org/pdf/2401.12345.pdf' })
  openAccessPdfUrl?: string;

  @ApiPropertyOptional()
  abstract?: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  citationCount?: number | string | null;

  @ApiPropertyOptional({ type: [String] })
  keywords?: string[];

  @ApiPropertyOptional({ type: [String] })
  tags?: string[];

  @ApiPropertyOptional({ example: 'journal-article' })
  type?: string;

  @ApiPropertyOptional({ example: 'journalArticle' })
  itemType?: string;

  @ApiPropertyOptional({ example: 'Nature' })
  containerTitle?: string;

  @ApiPropertyOptional({ example: 98.5 })
  score?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  extraFields?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  provenance?: Record<string, unknown> | null;
}

export class ResolveAcademicQueryResponseDto {
  @ApiProperty({ example: true })
  found!: boolean;

  @ApiPropertyOptional({ type: ReferenceDataResponseDto, nullable: true })
  data!: ReferenceDataResponseDto | null;

  @ApiPropertyOptional({ example: 'doi' })
  queryType?: string;

  @ApiProperty({ example: 'CrossRef' })
  provider!: string;
}

export class SearchCrossRefResponseDto {
  @ApiProperty({ type: [ReferenceDataResponseDto] })
  works!: ReferenceDataResponseDto[];

  @ApiProperty({ example: 150 })
  totalResults!: number;
}

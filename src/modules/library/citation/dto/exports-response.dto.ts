import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ExportAnnotatedPdfResponseDto {
  @ApiProperty({ example: 'Paper_Title_annotated.pdf' })
  filename!: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: 'JVBERi0xLjQK...' })
  base64!: string;
}

export class ExportLibraryResponseDto {
  @ApiProperty({
    enum: ['bibtex', 'ris', 'csl-json', 'csl_json', 'csv', 'markdown'],
    example: 'bibtex',
  })
  format!: string;

  @ApiProperty({ example: 'library-export-2026-12-16.bib' })
  filename!: string;

  @ApiProperty({ example: 'application/x-bibtex' })
  mimeType!: string;

  @ApiProperty({ example: '@article{smith2024,...}' })
  content!: string;

  @ApiProperty({ example: 25 })
  itemCount!: number;

  @ApiPropertyOptional({ example: false })
  truncated?: boolean;

  @ApiPropertyOptional({ example: 25 })
  total?: number;

  @ApiPropertyOptional({ example: '@article{smith2024,...}' })
  bibtex?: string;
}

export class ExportByKeysResponseDto {
  @ApiProperty({ example: '@article{smith2024,...}' })
  content!: string;

  @ApiProperty({ example: 3 })
  count!: number;

  @ApiProperty({ example: 3 })
  itemCount!: number;

  @ApiProperty({ example: 'references.bib' })
  filename!: string;

  @ApiProperty({ type: [String] })
  foundKeys!: string[];

  @ApiProperty({ type: [String] })
  missingKeys!: string[];

  @ApiProperty({ example: '@article{smith2024,...}' })
  bibtex!: string;
}

export class ExportBundleCollectionDto {
  @ApiProperty({ example: 'col-uuid' })
  id!: string;

  @ApiProperty({ example: 'ML Papers' })
  name!: string;
}

export class ExportBundleFileEntryDto {
  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({ example: 'Paper Title' })
  title!: string;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: 'https://storage.example/paper.pdf' })
  fileUrl!: string;
}

export class ExportBundleResponseDto {
  @ApiProperty({ type: ExportBundleCollectionDto })
  collection!: ExportBundleCollectionDto;

  @ApiProperty({ example: 10 })
  totalItems!: number;

  @ApiProperty({ example: 8 })
  totalFiles!: number;

  @ApiProperty({ example: '@article{smith2024,...}' })
  bibtex!: string;

  @ApiProperty({ type: [ExportBundleFileEntryDto] })
  files!: ExportBundleFileEntryDto[];
}

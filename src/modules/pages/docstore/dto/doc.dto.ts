/**
 * modules/pages/docstore/dto/doc.dto.ts
 * Data Transfer Objects for Pages Docstore REST endpoints.
 * Request and response DTOs for the Docstore service.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsArray,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsDateString,
} from 'class-validator';
import { Prisma } from '@prisma/client';
import { DocRanges } from '../domain/doc-range';

export class CreateDocDto {
  @ApiProperty({
    description:
      'Relative path of the document (e.g. main.tex, chapters/intro.tex)',
  })
  @IsString()
  path!: string;

  @ApiPropertyOptional({
    description: 'Lines array of document text',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  lines?: string[];

  @ApiPropertyOptional({
    description: 'Raw document text (alternative to lines)',
  })
  @IsOptional()
  @IsString()
  text?: string;

  @ApiPropertyOptional({ description: 'Starting version sequence' })
  @IsOptional()
  @IsNumber()
  version?: number;

  @ApiPropertyOptional({ description: 'Initial ranges metadata' })
  @IsOptional()
  ranges?: DocRanges;

  @ApiPropertyOptional({ description: 'Owning Page UUID' })
  @IsOptional()
  @IsString()
  pageId?: string | null;

  id?: string;

  tx?: Prisma.TransactionClient;
}

export class UpdateDocDto {
  @ApiProperty({
    description: 'Updated lines array of document text',
    type: [String],
  })
  @IsArray()
  lines!: string[];

  @ApiPropertyOptional({
    description:
      'Deprecated compatibility field. The server assigns the document content version.',
    deprecated: true,
  })
  @IsOptional()
  @IsNumber()
  version?: number;

  @ApiPropertyOptional({
    description: 'Updated track changes and inline comments ranges',
  })
  @IsOptional()
  ranges?: DocRanges;

  @ApiPropertyOptional({
    description: 'Expected revision number for Optimistic Concurrency Control',
  })
  @IsOptional()
  @IsNumber()
  expectedRev?: number;

  @ApiPropertyOptional({
    description: 'Expected revision number alias (frontend SDK rev)',
  })
  @IsOptional()
  @IsNumber()
  rev?: number;
}

export class PatchDocDto {
  @ApiPropertyOptional({ description: 'Soft-delete flag' })
  @IsOptional()
  @IsBoolean()
  deleted?: boolean;

  @ApiPropertyOptional({ description: 'Renamed path of the document' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ description: 'Renamed path of the document (alias)' })
  @IsOptional()
  @IsString()
  path?: string;

  @ApiPropertyOptional({ description: 'Ranges metadata update' })
  @IsOptional()
  ranges?: DocRanges;

  @ApiPropertyOptional({ description: 'Timestamp of deletion' })
  @IsOptional()
  @IsDateString()
  deletedAt?: string;
}

export class DocResponseDto {
  @ApiProperty({ description: 'Unique document identifier' })
  _id!: string;

  @ApiPropertyOptional({ description: 'Alias for _id' })
  id?: string;

  @ApiPropertyOptional({ description: 'Owning workspace space identifier' })
  spaceId?: string;

  @ApiPropertyOptional({ description: 'Owning project identifier' })
  projectId?: string;

  @ApiPropertyOptional({
    description: 'Owning Page identifier',
    nullable: true,
  })
  pageId?: string | null;

  @ApiProperty({ description: 'Relative file path' })
  path!: string;

  @ApiProperty({ description: 'Document lines array', type: [String] })
  lines!: string[];

  @ApiProperty({ description: 'Optimistic Concurrency revision counter' })
  rev!: number;

  @ApiProperty({ description: 'Realtime collaboration version counter' })
  version!: number;

  @ApiProperty({ description: 'Track changes and inline comment ranges' })
  ranges!: DocRanges;

  @ApiProperty({ description: 'Content cryptographic hash' })
  hash!: string;

  @ApiProperty({ description: 'Total byte length' })
  sizeBytes!: number;

  @ApiProperty({
    description: 'Indicates whether content is stored in S3 cold tier',
  })
  inStorage!: boolean;

  @ApiProperty({
    description: 'Indicates whether document has been soft-deleted',
  })
  deleted!: boolean;
}

export class SearchDocumentsDto {
  @ApiPropertyOptional({ description: 'Workspace Space UUID override' })
  @IsOptional()
  @IsString()
  spaceId?: string;

  @ApiPropertyOptional({ description: 'Optional Page UUID filter' })
  @IsOptional()
  @IsString()
  pageId?: string;

  @ApiProperty({ description: 'Search query string or regular expression' })
  @IsString()
  query!: string;

  @ApiPropertyOptional({ description: 'Case-sensitive search toggle' })
  @IsOptional()
  @IsBoolean()
  caseSensitive?: boolean;

  @ApiPropertyOptional({ description: 'Whole-word match toggle' })
  @IsOptional()
  @IsBoolean()
  wholeWord?: boolean;

  @ApiPropertyOptional({ description: 'Interpret query as regular expression' })
  @IsOptional()
  @IsBoolean()
  useRegex?: boolean;

  @ApiPropertyOptional({
    description: 'Optional list of document IDs to restrict search to',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  fileIds?: string[];

  @ApiPropertyOptional({ description: 'Maximum matches to return' })
  @IsOptional()
  @IsNumber()
  maxResults?: number;
}

export class ReplaceDocumentsDto {
  @ApiPropertyOptional({ description: 'Workspace Space UUID override' })
  @IsOptional()
  @IsString()
  spaceId?: string;

  @ApiPropertyOptional({ description: 'Optional Page UUID filter' })
  @IsOptional()
  @IsString()
  pageId?: string;

  @ApiProperty({ description: 'Search query string or regular expression' })
  @IsString()
  query!: string;

  @ApiProperty({ description: 'Replacement text' })
  @IsString()
  replaceWith!: string;

  @ApiPropertyOptional({
    description: 'Optional list of document IDs to restrict replacement to',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  fileIds?: string[];

  @ApiPropertyOptional({ description: 'Case-sensitive match toggle' })
  @IsOptional()
  @IsBoolean()
  caseSensitive?: boolean;

  @ApiPropertyOptional({ description: 'Whole-word match toggle' })
  @IsOptional()
  @IsBoolean()
  wholeWord?: boolean;

  @ApiPropertyOptional({ description: 'Interpret query as regular expression' })
  @IsOptional()
  @IsBoolean()
  useRegex?: boolean;
}

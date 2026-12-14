import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { ProjectResponseDto } from '../../core/dto/response.dto';
import {
  ArchiveCursorMeta,
  ArchiveQueryTab,
  ArchivedPageSummary,
  ArchivedWorkItemSummary,
} from '../types/archive.types';

export { ProjectResponseDto };

export class QueryProjectArchivesDto {
  @ApiPropertyOptional({
    description: 'Search filter across archived work items and pages',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Optional entity filter (all | work-items | pages)',
    enum: ['all', 'work-items', 'pages'],
  })
  @IsOptional()
  @IsIn(['all', 'work-items', 'pages'])
  type?: ArchiveQueryTab;

  @ApiPropertyOptional({
    description: 'Keyset cursor UUID from previous page nextCursor',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Page size (default 50, max 100)',
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class BulkArchiveProjectItemsDto {
  @ApiPropertyOptional({
    description:
      'Active work item UUIDs to archive within the project (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workItemIds?: string[];

  @ApiPropertyOptional({
    description: 'Alias for workItemIds',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ids?: string[];

  @ApiPropertyOptional({
    description:
      'Active page document UUIDs to archive within the project (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pageIds?: string[];
}

export class BulkRestoreProjectArchivesDto {
  @ApiPropertyOptional({
    description: 'Work item UUIDs to restore within the project (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workItemIds?: string[];

  @ApiPropertyOptional({
    description: 'Alias for workItemIds',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ids?: string[];

  @ApiPropertyOptional({
    description: 'Page document UUIDs to restore to published status (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pageIds?: string[];
}

export class BulkArchiveWorkItemsDto {
  @ApiProperty({
    description: 'Work item UUIDs to archive within the project (max 200)',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  workItemIds!: string[];
}

export class BulkDeleteProjectArchivesDto {
  @ApiPropertyOptional({
    description: 'Archived work item UUIDs to permanently delete (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workItemIds?: string[];

  @ApiPropertyOptional({
    description: 'Archived page document UUIDs to permanently delete (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pageIds?: string[];
}

export class ProjectScopedArchivesResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: [Object] })
  workItems!: ArchivedWorkItemSummary[];

  @ApiProperty({ type: [Object] })
  pages!: ArchivedPageSummary[];

  @ApiProperty()
  counts!: {
    workItems: number;
    pages: number;
    total: number;
  };

  @ApiProperty()
  pagination!: {
    workItems: ArchiveCursorMeta;
    pages: ArchiveCursorMeta;
  };
}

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
  ArchiveCountsDto,
  ArchivedWorkItemSummaryDto,
  ArchivePaginationPairDto,
} from './archive-response.dto';
import {
  ArchiveCursorMeta,
  ArchiveQueryTab,
  ArchivedWorkItemSummary,
} from '../types/archive.types';

export { ProjectResponseDto };

export class QueryProjectArchivesDto {
  @ApiPropertyOptional({
    description: 'Search filter across archived work items',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Work Item archive filter',
    enum: ['all', 'work-items'],
  })
  @IsOptional()
  @IsIn(['all', 'work-items'])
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
    description:
      'Archived work item UUIDs to move to Work Item Trash (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workItemIds?: string[];
}

export class ProjectScopedArchivesResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: [ArchivedWorkItemSummaryDto] })
  workItems!: ArchivedWorkItemSummary[];

  @ApiProperty({ type: ArchiveCountsDto })
  counts!: {
    workItems: number;
    total: number;
  };

  @ApiProperty({ type: ArchivePaginationPairDto })
  pagination!: {
    workItems: ArchiveCursorMeta;
  };
}

export class QueryWorkItemTrashDto {
  @ApiPropertyOptional({ description: 'Search deleted work items' })
  @IsOptional()
  @IsString()
  search?: string;
}

export class RestoreWorkItemTrashDto {
  @ApiProperty({
    type: [String],
    description: 'Deleted work item UUIDs to restore',
  })
  @IsArray()
  @IsString({ each: true })
  workItemIds!: string[];
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProjectResponseDto } from '../../core/dto/response.dto';

export class ArchivedWorkItemAssigneeDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  name!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar!: string | null;
}

export class ArchivedWorkItemSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  priority!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  stateId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  stateGroup!: string | null;

  @ApiProperty()
  completed!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  archivedAt!: Date | string | null;

  @ApiProperty({ type: String })
  updatedAt!: Date | string;

  @ApiProperty()
  spaceId!: string;

  @ApiPropertyOptional({ type: ArchivedWorkItemAssigneeDto, nullable: true })
  assignee!: ArchivedWorkItemAssigneeDto | null;
}

export class ArchiveCursorMetaDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;
}

export class ArchiveCountsDto {
  @ApiProperty()
  workItems!: number;

  @ApiProperty()
  total!: number;
}

export class ArchivePaginationPairDto {
  @ApiProperty({ type: ArchiveCursorMetaDto })
  workItems!: ArchiveCursorMetaDto;
}

export class ArchivedProjectsListResponseDto {
  @ApiProperty({ type: [ProjectResponseDto] })
  projects!: ProjectResponseDto[];
}

export class ArchiveProjectMutationResponseDto {
  @ApiProperty({ example: 'Project archived successfully' })
  message!: string;

  @ApiProperty({ type: ProjectResponseDto })
  project!: ProjectResponseDto;
}

export class ArchiveItemsOutcomeDto {
  @ApiProperty({ enum: ['archive'], example: 'archive' })
  kind!: 'archive';

  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 2 })
  archivedWorkItems!: number;

  @ApiProperty({ example: 'Archived 3 item(s)' })
  message!: string;
}

export class ArchiveWorkItemsOutcomeDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 2 })
  archivedWorkItems!: number;

  @ApiProperty({ example: 'Archived 2 work item(s)' })
  message!: string;
}

export class RestoreArchivesOutcomeDto {
  @ApiProperty({ enum: ['restore'], example: 'restore' })
  kind!: 'restore';

  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 2 })
  restoredWorkItems!: number;

  @ApiProperty({ example: 'Successfully restored 3 item(s)' })
  message!: string;
}

export class DeleteArchivesOutcomeDto {
  @ApiProperty({ enum: ['delete'], example: 'delete' })
  kind!: 'delete';

  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 2 })
  deletedWorkItems!: number;

  @ApiProperty({ example: 'Moved 3 item(s) to Work Item Trash' })
  message!: string;
}

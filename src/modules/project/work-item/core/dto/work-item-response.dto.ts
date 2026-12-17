import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { WorkItemPriority } from '@prisma/client';

export class WorkItemUserMinimalDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;
}

export class WorkItemStateMinimalDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  color!: string;

  @ApiProperty()
  group!: string;

  @ApiProperty()
  sequence!: number;

  @ApiProperty()
  isDefault!: boolean;
}

export class WorkItemLabelMinimalDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  color!: string;
}

export class WorkItemParentMinimalDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;
}

export class WorkItemChildMinimalDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;

  @ApiProperty()
  columnId!: string;

  @ApiProperty()
  completed!: boolean;

  @ApiPropertyOptional({ type: String })
  stateGroup?: string;

  @ApiProperty()
  rank!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  assigneeId!: string | null;

  @ApiPropertyOptional({ type: WorkItemUserMinimalDto, nullable: true })
  assignee?: WorkItemUserMinimalDto | null;

  @ApiPropertyOptional({ type: WorkItemStateMinimalDto, nullable: true })
  state?: WorkItemStateMinimalDto | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  dueDate?: Date | string | null;
}

export class WorkItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  sequenceNumber?: number | null;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty()
  columnId!: string;

  @ApiPropertyOptional({ type: WorkItemStateMinimalDto, nullable: true })
  state?: WorkItemStateMinimalDto | null;

  @ApiPropertyOptional({ type: String })
  stateGroup?: string;

  @ApiPropertyOptional({ type: Number })
  progressPercentage?: number;

  @ApiProperty({ enum: WorkItemPriority })
  priority!: WorkItemPriority;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  relations?: Record<string, unknown> | unknown[] | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  startDate?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  dueDate?: string | null;

  @ApiProperty({ type: [WorkItemLabelMinimalDto] })
  labels!: WorkItemLabelMinimalDto[];

  @ApiPropertyOptional({ type: [String] })
  labelIds?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  attachments?: Record<string, unknown> | null;

  @ApiProperty()
  completed!: boolean;

  @ApiProperty()
  rank!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  timeSpent?: number | null;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  authorId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  assigneeId?: string | null;

  @ApiPropertyOptional({ type: [String] })
  assigneeIds?: string[];

  @ApiPropertyOptional({ type: [WorkItemUserMinimalDto] })
  assignees?: WorkItemUserMinimalDto[];

  @ApiPropertyOptional({ type: String, nullable: true })
  parentWorkItemId?: string | null;

  @ApiPropertyOptional({ type: WorkItemParentMinimalDto, nullable: true })
  parentWorkItem?: WorkItemParentMinimalDto | null;

  @ApiPropertyOptional({ type: [WorkItemChildMinimalDto] })
  childWorkItems?: WorkItemChildMinimalDto[];

  @ApiPropertyOptional({ type: Number })
  childWorkItemCount?: number;

  @ApiPropertyOptional({ type: Number })
  childWorkItemCompletedCount?: number;

  @ApiPropertyOptional({ type: WorkItemUserMinimalDto, nullable: true })
  assignee?: WorkItemUserMinimalDto | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class WorkItemDetailResponseDto extends WorkItemResponseDto {
  @ApiProperty({ type: () => WorkItemResponseDto })
  workItem!: WorkItemResponseDto;
}

export class WorkItemWrapperResponseDto {
  @ApiProperty({ type: WorkItemResponseDto })
  workItem!: WorkItemResponseDto;
}

export class WorkItemMutationWithMessageResponseDto {
  @ApiProperty({ example: 'WorkItem duplicated successfully' })
  message!: string;

  @ApiProperty({ type: WorkItemResponseDto })
  workItem!: WorkItemResponseDto;
}

export class WorkItemMessageResponseDto {
  @ApiProperty({ example: 'WorkItem deleted successfully' })
  message!: string;
}

export class WorkItemBulkCountResponseDto {
  @ApiProperty({ example: '3 work items updated successfully' })
  message!: string;

  @ApiProperty({ example: 3 })
  count!: number;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { WorkItemPriority } from '@prisma/client';

export class DraftStateSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  isDefault!: boolean;
}

export class DraftProjectSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;

  @ApiPropertyOptional({ type: [DraftStateSummaryDto] })
  states?: DraftStateSummaryDto[];
}

export class WorkItemDraftResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  createdById!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  description!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  stateId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  columnId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty()
  authorId!: string;

  @ApiProperty({ enum: WorkItemPriority })
  priority!: WorkItemPriority;

  @ApiPropertyOptional({ type: Date, nullable: true })
  startDate!: Date | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  dueDate!: Date | null;

  @ApiProperty({ type: [String] })
  labels!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  assigneeId!: string | null;

  @ApiProperty({ type: [String] })
  assigneeIds!: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  metadata!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: DraftProjectSummaryDto, nullable: true })
  project!: DraftProjectSummaryDto | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class DraftListResponseDto {
  @ApiProperty({ example: 1 })
  total!: number;

  @ApiProperty({ type: [WorkItemDraftResponseDto] })
  drafts!: WorkItemDraftResponseDto[];

  @ApiProperty({ example: false })
  isEmpty!: boolean;
}

export class DeleteDraftResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  id!: string;
}

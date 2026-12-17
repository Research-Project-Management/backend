import { ApiProperty } from '@nestjs/swagger';
import { MilestoneStatus } from '@prisma/client';
import type { MilestoneStatusValue } from '../domain/milestone.policy';

export class MilestoneProgressDto {
  @ApiProperty({ example: 10 })
  totalItems!: number;

  @ApiProperty({ example: 4 })
  completedItems!: number;

  @ApiProperty({ example: 40 })
  completionPercentage!: number;
}

export class MilestoneWorkItemStateDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ example: 'In Progress' })
  name!: string;

  @ApiProperty({ example: '#3B82F6' })
  color!: string;

  @ApiProperty({ example: 'started' })
  group!: string;
}

export class MilestoneWorkItemSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true, example: 'PROJ-12' })
  identifier!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  completed!: boolean;

  @ApiProperty({ example: 'medium' })
  priority!: string;

  @ApiProperty({ type: Date, nullable: true })
  dueDate!: Date | null;

  @ApiProperty({ type: MilestoneWorkItemStateDto })
  state!: MilestoneWorkItemStateDto;
}

export class MilestoneResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ example: 'Proposal Submission' })
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: Date, nullable: true })
  targetDate!: Date | null;

  @ApiProperty({ enum: MilestoneStatus })
  status!: MilestoneStatusValue;

  @ApiProperty({ example: 0 })
  sequence!: number;

  @ApiProperty({ type: String, nullable: true })
  createdById!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty({ type: MilestoneProgressDto })
  progress!: MilestoneProgressDto;
}

export class MilestoneDetailResponseDto extends MilestoneResponseDto {
  @ApiProperty({ type: [MilestoneWorkItemSummaryDto] })
  workItems!: MilestoneWorkItemSummaryDto[];
}

export class MilestoneListResponseDto {
  @ApiProperty({ type: [MilestoneResponseDto] })
  milestones!: MilestoneResponseDto[];

  @ApiProperty({ example: 3 })
  total!: number;
}

export class DeleteMilestoneResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty()
  id!: string;
}

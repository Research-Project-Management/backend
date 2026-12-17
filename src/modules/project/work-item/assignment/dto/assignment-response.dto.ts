import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '@prisma/client';

export class EligibleAssigneeUserDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  name!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  email!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar!: string | null;
}

export class EligibleAssigneeMemberDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty({ enum: Role })
  role!: Role;

  @ApiProperty({ type: Date })
  joinedAt!: Date;

  @ApiProperty({ type: EligibleAssigneeUserDto })
  user!: EligibleAssigneeUserDto;
}

export class EligibleAssigneesResponseDto {
  @ApiProperty({ type: [EligibleAssigneeMemberDto] })
  members!: EligibleAssigneeMemberDto[];
}

export class AssignedWorkItemSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  stateId!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  assigneeId?: string | null;

  @ApiPropertyOptional({ type: [String] })
  assigneeIds?: string[];

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class AssignWorkItemResponseDto {
  @ApiProperty({ type: AssignedWorkItemSummaryDto })
  workItem!: AssignedWorkItemSummaryDto;

  @ApiPropertyOptional({ type: String, nullable: true })
  previousAssigneeId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  newAssigneeId!: string | null;
}

export class BulkAssignResponseDto {
  @ApiProperty({ example: 3 })
  updatedCount!: number;

  @ApiProperty({ type: [String] })
  workItemIds!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  assigneeId!: string | null;
}

export class WorkItemAssigneesResponseDto {
  @ApiProperty({ type: [EligibleAssigneeUserDto] })
  assignees!: EligibleAssigneeUserDto[];
}

export class WorkItemAssigneeIdsResponseDto {
  @ApiProperty({ type: [String] })
  assignees!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  primaryAssigneeId!: string | null;
}

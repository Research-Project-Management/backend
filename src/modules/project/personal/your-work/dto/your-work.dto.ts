import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsBoolean, IsArray, IsOptional } from 'class-validator';
import type {
  UserWorkItem,
  YourWorkActivityItem,
  ProjectWorkloadBreakdown,
  UserProfileData,
  YourWorkRecentItem,
} from '../types/your-work.types';

export class YourWorkSummaryDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  projectId?: string;

  @ApiProperty()
  @IsString()
  userId!: string;

  @ApiProperty({ description: 'Work items assigned to the user' })
  @IsArray()
  assigned!: UserWorkItem[];

  @ApiProperty({ description: 'Work items created by the user' })
  @IsArray()
  created!: UserWorkItem[];

  @ApiProperty({ description: 'Active work items due within the next 7 days' })
  @IsArray()
  dueSoon!: UserWorkItem[];

  @ApiProperty({ description: 'Active work items past their due date' })
  @IsArray()
  overdue!: UserWorkItem[];

  @ApiProperty({
    description: 'Formatted activity feed items for the project or user',
  })
  @IsArray()
  activity!: YourWorkActivityItem[];

  @ApiProperty({ description: 'Recently interacted items' })
  @IsArray()
  recent!: YourWorkRecentItem[];

  @ApiProperty({
    description:
      'Workload breakdown across canonical state groups for assigned work items',
  })
  @IsOptional()
  stateGroupBreakdown?: Record<string, number>;

  @ApiProperty({ description: 'Workload breakdown across priority levels' })
  @IsOptional()
  priorityBreakdown?: Record<string, number>;

  @ApiProperty({ description: 'Workload and progress breakdown by project' })
  @IsOptional()
  @IsArray()
  projectBreakdown?: ProjectWorkloadBreakdown[];

  @ApiProperty({
    description: 'User profile metadata (display name, avatar, joined on)',
  })
  @IsOptional()
  userData?: UserProfileData;

  @ApiProperty({
    description:
      'Flag indicating if user has no work items across all categories',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  isEmpty?: boolean;

  @ApiProperty()
  @IsBoolean()
  success!: boolean;
}

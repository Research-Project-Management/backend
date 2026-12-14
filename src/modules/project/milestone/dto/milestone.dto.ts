import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { MilestoneStatus } from '@prisma/client';

export class CreateMilestoneDto {
  @ApiProperty({
    description: 'Milestone display name',
    example: 'Proposal Submission',
    maxLength: 150,
  })
  @IsString()
  @IsNotEmpty({ message: 'Milestone name is required' })
  @MaxLength(150, { message: 'Milestone name cannot exceed 150 characters' })
  name!: string;

  @ApiPropertyOptional({
    description: 'Optional milestone description or acceptance criteria',
    example: 'Finalize literature review and submit research proposal.',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({
    description: 'Target due date (YYYY-MM-DD)',
    example: '2026-12-15',
  })
  @IsDateString()
  @IsOptional()
  targetDate?: string | null;

  @ApiPropertyOptional({
    description: 'Milestone lifecycle status',
    enum: MilestoneStatus,
    default: MilestoneStatus.active,
  })
  @IsEnum(MilestoneStatus)
  @IsOptional()
  status?: MilestoneStatus;

  @ApiPropertyOptional({
    description: 'Display order sequence',
    example: 0,
  })
  @IsInt()
  @Min(0)
  @IsOptional()
  sequence?: number;
}

export class UpdateMilestoneDto extends PartialType(CreateMilestoneDto) {}

export class QueryMilestoneDto {
  @ApiPropertyOptional({
    description: 'Filter by milestone status',
    enum: MilestoneStatus,
  })
  @IsEnum(MilestoneStatus)
  @IsOptional()
  status?: MilestoneStatus;
}

export class LinkMilestoneWorkItemsDto {
  @ApiProperty({
    description: 'Work item IDs to link to this milestone',
    type: [String],
  })
  @IsArray()
  @ArrayNotEmpty({ message: 'At least one work item ID is required' })
  @IsUUID('all', { each: true })
  workItemIds!: string[];
}

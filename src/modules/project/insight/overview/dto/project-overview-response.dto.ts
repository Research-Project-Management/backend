import { ApiProperty } from '@nestjs/swagger';

export type { ProjectOverview as ProjectOverviewResponseDto } from '../types/overview.types';

export class OverviewProjectStateDto {
  @ApiProperty({ example: 'Active' })
  name!: string;

  @ApiProperty({ example: 'execution' })
  group!: string;

  @ApiProperty({ example: '#10B981' })
  color!: string;
}

export class OverviewProjectInfoDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'PROJ' })
  identifier!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: String, nullable: true })
  institution!: string | null;

  @ApiProperty({ type: OverviewProjectStateDto, nullable: true })
  state!: OverviewProjectStateDto | null;

  @ApiProperty({ type: String, nullable: true })
  startDate!: string | null;

  @ApiProperty({ type: String, nullable: true })
  targetDate!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class OverviewMemberDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl!: string | null;

  @ApiProperty({ example: 'owner' })
  role!: string;
}

export class OverviewPageItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ example: 'draft' })
  status!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class OverviewLibraryItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: Number, nullable: true, example: 2025 })
  year!: number | null;

  @ApiProperty({ type: String, nullable: true })
  firstAuthor!: string | null;

  @ApiProperty()
  createdAt!: string;
}

export class OverviewWorkSummaryDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  overdue!: number;
}

export class OverviewMilestoneSummaryDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  active!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  overdue!: number;
}

export class OverviewMilestoneFocusDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  targetDate!: string | null;

  @ApiProperty({ example: 'active' })
  status!: string;

  @ApiProperty()
  totalWorkItems!: number;

  @ApiProperty()
  completedWorkItems!: number;
}

export class OverviewProjectUpdateAuthorDto {
  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl!: string | null;
}

export class OverviewProjectUpdateDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ type: OverviewProjectUpdateAuthorDto })
  author!: OverviewProjectUpdateAuthorDto;
}

export class OverviewExperimentSummaryDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  runs!: number;

  @ApiProperty()
  completedRuns!: number;

  @ApiProperty()
  failedRuns!: number;
}

export class OverviewCountSummaryDto {
  @ApiProperty()
  total!: number;
}

export class ProjectOverviewSwaggerDto {
  @ApiProperty({ type: OverviewProjectInfoDto })
  project!: OverviewProjectInfoDto;

  @ApiProperty({ type: [OverviewMemberDto] })
  members!: OverviewMemberDto[];

  @ApiProperty({ type: [OverviewPageItemDto] })
  recentPages!: OverviewPageItemDto[];

  @ApiProperty({ type: [OverviewLibraryItemDto] })
  recentLibraryItems!: OverviewLibraryItemDto[];

  @ApiProperty({ type: OverviewWorkSummaryDto })
  workItems!: OverviewWorkSummaryDto;

  @ApiProperty({ type: OverviewMilestoneSummaryDto })
  milestones!: OverviewMilestoneSummaryDto;

  @ApiProperty({ type: [OverviewMilestoneFocusDto] })
  milestoneFocus!: OverviewMilestoneFocusDto[];

  @ApiProperty({ type: OverviewProjectUpdateDto, nullable: true })
  latestProjectUpdate!: OverviewProjectUpdateDto | null;

  @ApiProperty({ type: OverviewExperimentSummaryDto })
  experiments!: OverviewExperimentSummaryDto;

  @ApiProperty({ type: OverviewCountSummaryDto })
  library!: OverviewCountSummaryDto;

  @ApiProperty({ type: OverviewCountSummaryDto })
  pages!: OverviewCountSummaryDto;
}

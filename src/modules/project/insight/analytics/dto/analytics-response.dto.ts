import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  MilestoneHealthStatus,
  StateGroup,
  ThroughputGranularity,
  ThroughputRange,
  WorkItemPriorityValue,
} from '../types/analytics.types';

const STATE_GROUPS: StateGroup[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
];

const PRIORITIES: WorkItemPriorityValue[] = [
  'urgent',
  'high',
  'medium',
  'low',
  'none',
];

const MILESTONE_HEALTH_STATUSES: MilestoneHealthStatus[] = [
  'on_track',
  'at_risk',
  'overdue',
  'completed',
];

export class ProjectHealthMetricsDto {
  @ApiProperty()
  totalItems!: number;

  @ApiProperty()
  completedItems!: number;

  @ApiProperty()
  inProgressItems!: number;

  @ApiProperty()
  unassignedItems!: number;

  @ApiProperty()
  overdueItems!: number;

  @ApiProperty()
  blockedItems!: number;

  @ApiProperty()
  stalledItems!: number;

  @ApiProperty()
  completionRate!: number;
}

export class ResearchAssetsMetricsDto {
  @ApiProperty()
  pagesCount!: number;

  @ApiProperty()
  openReviewComments!: number;

  @ApiProperty()
  libraryItemsCount!: number;

  @ApiProperty()
  annotationsCount!: number;

  @ApiPropertyOptional({ type: Number })
  experimentRunsCount?: number;

  @ApiPropertyOptional({ type: Number })
  verifiedCapsulesCount?: number;
}

export class AttentionWorkItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  identifier!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: ['overdue', 'blocked'] })
  reason!: 'overdue' | 'blocked';

  @ApiProperty({ type: String, nullable: true })
  dueDate!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  daysOverdue!: number | null;

  @ApiProperty({ type: String, nullable: true })
  assigneeName!: string | null;
}

export class MilestoneReadinessItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  targetDate!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  daysRemaining!: number | null;

  @ApiProperty()
  totalItems!: number;

  @ApiProperty()
  completedItems!: number;

  @ApiProperty()
  overdueItems!: number;

  @ApiProperty()
  completionRate!: number;

  @ApiProperty({ enum: MILESTONE_HEALTH_STATUSES })
  healthStatus!: MilestoneHealthStatus;
}

export class ProjectAnalyticsSummaryResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  projectName!: string;

  @ApiProperty()
  memberCount!: number;

  @ApiProperty()
  generatedAt!: string;

  @ApiProperty({ type: ProjectHealthMetricsDto })
  health!: ProjectHealthMetricsDto;

  @ApiProperty({ type: ResearchAssetsMetricsDto })
  assets!: ResearchAssetsMetricsDto;

  @ApiProperty({ type: [MilestoneReadinessItemDto] })
  milestones!: MilestoneReadinessItemDto[];

  @ApiProperty({ type: [AttentionWorkItemDto] })
  attentionItems!: AttentionWorkItemDto[];
}

export class ThroughputTotalsDto {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  netDelta!: number;
}

export class ThroughputPointDto {
  @ApiProperty()
  bucket!: string;

  @ApiProperty()
  created!: number;

  @ApiProperty()
  completed!: number;
}

export class ProjectThroughputSeriesResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty({ enum: ['14d', '30d', '90d'] })
  range!: ThroughputRange;

  @ApiProperty({ enum: ['day', 'week'] })
  granularity!: ThroughputGranularity;

  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty({ type: ThroughputTotalsDto })
  totals!: ThroughputTotalsDto;

  @ApiProperty({ type: [ThroughputPointDto] })
  points!: ThroughputPointDto[];
}

export class MemberWorkloadItemDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl!: string | null;

  @ApiProperty()
  total!: number;

  @ApiProperty({ default: 0 })
  backlog!: number;

  @ApiProperty({ default: 0 })
  unstarted!: number;

  @ApiProperty()
  inProgress!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty({ default: 0 })
  cancelled!: number;

  @ApiProperty()
  fractionalCompleted!: number;

  @ApiProperty()
  highPriorityCompleted!: number;

  @ApiProperty()
  overdue!: number;

  @ApiProperty()
  pagesCount!: number;

  @ApiProperty()
  libraryNotesCount!: number;

  @ApiProperty()
  libraryItemsCount!: number;

  @ApiProperty()
  experimentRunsCount!: number;

  @ApiProperty()
  peerReviewCommentsCount!: number;
}

export class StateGroupCountItemDto {
  @ApiProperty({ enum: STATE_GROUPS })
  group!: StateGroup;

  @ApiProperty()
  count!: number;

  @ApiProperty()
  percentage!: number;
}

export class PriorityCountItemDto {
  @ApiProperty({ enum: PRIORITIES })
  priority!: WorkItemPriorityValue;

  @ApiProperty()
  count!: number;
}

export class LabelBreakdownItemDto {
  @ApiProperty()
  labelId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  color!: string;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  completed!: number;
}

export class MilestoneMemberStatsDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  fractionalCompleted!: number;

  @ApiProperty()
  inProgress!: number;

  @ApiProperty()
  overdue!: number;
}

export class MilestoneMemberCrossTabRowDto {
  @ApiProperty()
  milestoneId!: string;

  @ApiProperty()
  milestoneName!: string;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  completionRate!: number;

  @ApiProperty({ type: [MilestoneMemberStatsDto] })
  members!: MilestoneMemberStatsDto[];
}

export class ProjectAnalyticsBreakdownResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: String, nullable: true })
  milestoneId!: string | null;

  @ApiProperty({ type: [MemberWorkloadItemDto] })
  byMember!: MemberWorkloadItemDto[];

  @ApiProperty({ type: [StateGroupCountItemDto] })
  byStateGroup!: StateGroupCountItemDto[];

  @ApiProperty({ type: [PriorityCountItemDto] })
  byPriority!: PriorityCountItemDto[];

  @ApiProperty({ type: [LabelBreakdownItemDto] })
  byLabel!: LabelBreakdownItemDto[];

  @ApiProperty({ type: [MilestoneMemberCrossTabRowDto] })
  byMilestoneMember!: MilestoneMemberCrossTabRowDto[];
}

export class WeeklyProgressReportResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  projectName!: string;

  @ApiProperty()
  rangeDays!: number;

  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty()
  generatedAt!: string;

  @ApiProperty()
  markdown!: string;
}

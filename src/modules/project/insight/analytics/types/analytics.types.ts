export type StateGroup =
  'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export type WorkItemPriorityValue =
  'urgent' | 'high' | 'medium' | 'low' | 'none';

export type MilestoneHealthStatus =
  'on_track' | 'at_risk' | 'overdue' | 'completed';

export type ThroughputRange = '14d' | '30d' | '90d';
export type ThroughputGranularity = 'day' | 'week';

export interface ProjectHealthMetrics {
  readonly totalItems: number;
  readonly completedItems: number;
  readonly inProgressItems: number;
  readonly unassignedItems: number;
  readonly overdueItems: number;
  readonly blockedItems: number;
  readonly stalledItems: number;
  readonly completionRate: number;
}

export interface ResearchAssetsMetrics {
  readonly pagesCount: number;
  readonly openReviewComments: number;
  readonly libraryItemsCount: number;
  readonly annotationsCount: number;
  readonly experimentRunsCount?: number;
  readonly verifiedCapsulesCount?: number;
}

export interface AttentionWorkItem {
  readonly id: string;
  readonly identifier: string | null;
  readonly title: string;
  readonly reason: 'overdue' | 'blocked';
  readonly dueDate: string | null;
  readonly daysOverdue: number | null;
  readonly assigneeName: string | null;
}

export interface MilestoneReadinessItem {
  readonly id: string;
  readonly title: string;
  readonly targetDate: string | null;
  readonly daysRemaining: number | null;
  readonly totalItems: number;
  readonly completedItems: number;
  readonly overdueItems: number;
  readonly completionRate: number;
  readonly healthStatus: MilestoneHealthStatus;
}

export interface ProjectAnalyticsSummary {
  readonly projectId: string;
  readonly projectName: string;
  readonly memberCount: number;
  readonly generatedAt: string;
  readonly health: ProjectHealthMetrics;
  readonly assets: ResearchAssetsMetrics;
  readonly milestones: readonly MilestoneReadinessItem[];
  readonly attentionItems: readonly AttentionWorkItem[];
}

export interface ThroughputPoint {
  readonly bucket: string;
  readonly created: number;
  readonly completed: number;
}

export interface ProjectThroughputSeries {
  readonly projectId: string;
  readonly range: ThroughputRange;
  readonly granularity: ThroughputGranularity;
  readonly from: string;
  readonly to: string;
  readonly totals: {
    readonly created: number;
    readonly completed: number;
    readonly netDelta: number;
  };
  readonly points: readonly ThroughputPoint[];
}

export interface MemberWorkloadItem {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly total: number;
  readonly backlog?: number;
  readonly unstarted?: number;
  readonly inProgress: number;
  readonly completed: number;
  readonly cancelled?: number;
  readonly fractionalCompleted: number;
  readonly highPriorityCompleted: number;
  readonly overdue: number;
  readonly pagesCount: number;
  readonly libraryNotesCount: number;
  readonly libraryItemsCount: number;
  readonly experimentRunsCount: number;
  readonly peerReviewCommentsCount: number;
}

export interface MilestoneMemberStats {
  readonly userId: string;
  readonly name: string;
  readonly total: number;
  readonly completed: number;
  readonly fractionalCompleted: number;
  readonly inProgress: number;
  readonly overdue: number;
}

export interface MilestoneMemberCrossTabRow {
  readonly milestoneId: string;
  readonly milestoneName: string;
  readonly total: number;
  readonly completed: number;
  readonly completionRate: number;
  readonly members: readonly MilestoneMemberStats[];
}

export interface StateGroupCountItem {
  readonly group: StateGroup;
  readonly count: number;
  readonly percentage: number;
}

export interface PriorityCountItem {
  readonly priority: WorkItemPriorityValue;
  readonly count: number;
}

export interface LabelBreakdownItem {
  readonly labelId: string;
  readonly name: string;
  readonly color: string;
  readonly total: number;
  readonly completed: number;
}

export interface ProjectAnalyticsBreakdown {
  readonly projectId: string;
  readonly milestoneId: string | null;
  readonly byMember: readonly MemberWorkloadItem[];
  readonly byStateGroup: readonly StateGroupCountItem[];
  readonly byPriority: readonly PriorityCountItem[];
  readonly byLabel: readonly LabelBreakdownItem[];
  readonly byMilestoneMember: readonly MilestoneMemberCrossTabRow[];
}

export interface WeeklyProgressReport {
  readonly projectId: string;
  readonly projectName: string;
  readonly rangeDays: number;
  readonly from: string;
  readonly to: string;
  readonly generatedAt: string;
  readonly markdown: string;
}

// ── Repository Raw Projection Rows (DB-agnostic for Pure Domain) ──────────────

export interface SummaryWorkItemRow {
  readonly id: string;
  readonly identifier: string | null;
  readonly title: string;
  readonly stateGroup: string;
  readonly completed: boolean;
  readonly dueDate: Date | null;
  readonly updatedAt: Date;
  readonly milestoneId: string | null;
  readonly hasAssignee: boolean;
  readonly primaryAssigneeName: string | null;
}

export interface SummaryMilestoneRow {
  readonly id: string;
  readonly name: string;
  readonly targetDate: Date | null;
  readonly status: string;
}

export interface BlockingRelationRow {
  readonly sourceId: string;
  readonly targetId: string;
  readonly type: string;
}

export interface ThroughputWorkItemRow {
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly isCompleted: boolean;
}

export interface BreakdownWorkItemRow {
  readonly id: string;
  readonly stateGroup: string;
  readonly completed?: boolean;
  readonly priority: string;
  readonly dueDate: Date | null;
  readonly milestoneId?: string | null;
  readonly milestoneName?: string | null;
  readonly assignees: readonly {
    readonly userId: string;
    readonly name: string;
    readonly avatarUrl: string | null;
  }[];
  readonly labels: readonly {
    readonly labelId: string;
    readonly name: string;
    readonly color: string;
  }[];
}

export interface MemberAssetContributionRow {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly pagesCount: number;
  readonly libraryNotesCount: number;
  readonly libraryItemsCount?: number;
  readonly experimentRunsCount?: number;
  readonly peerReviewCommentsCount?: number;
}

export interface WeeklyReportInput {
  readonly projectId: string;
  readonly projectName: string;
  readonly rangeDays: number;
  readonly from: Date;
  readonly to: Date;
  readonly summary: ProjectAnalyticsSummary;
  readonly completedWorkItems: readonly {
    readonly identifier: string | null;
    readonly title: string;
  }[];
  readonly recentLibraryItems: readonly {
    readonly title: string;
    readonly year: number | null;
  }[];
  readonly updatedPages: readonly {
    readonly title: string;
    readonly status: string;
  }[];
}

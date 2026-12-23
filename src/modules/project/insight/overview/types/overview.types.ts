export interface OverviewProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly identifier: string;
  readonly description: string;
  readonly institution: string | null;
  readonly state: {
    readonly name: string;
    readonly group: string;
    readonly color: string;
  } | null;
  readonly startDate: string | null;
  readonly targetDate: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OverviewMember {
  readonly userId: string;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly role: string;
}

export interface OverviewPageItem {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface OverviewLibraryItem {
  readonly id: string;
  readonly title: string;
  readonly year: number | null;
  readonly firstAuthor: string | null;
  readonly createdAt: string;
}

export interface OverviewWorkSummary {
  readonly total: number;
  readonly completed: number;
  readonly overdue: number;
}

export interface OverviewMilestoneSummary {
  readonly total: number;
  readonly active: number;
  readonly completed: number;
  readonly overdue: number;
}

export interface OverviewMilestoneFocus {
  readonly id: string;
  readonly name: string;
  readonly targetDate: string | null;
  readonly status: string;
  readonly totalWorkItems: number;
  readonly completedWorkItems: number;
}

export interface OverviewProjectUpdate {
  readonly id: string;
  readonly message: string;
  readonly createdAt: string;
  readonly author: {
    readonly name: string;
    readonly avatarUrl: string | null;
  };
}

export interface OverviewExperimentSummary {
  readonly total: number;
  readonly runs: number;
  readonly completedRuns: number;
  readonly failedRuns: number;
}

export interface OverviewCountSummary {
  readonly total: number;
}

export interface ProjectOverview {
  readonly project: OverviewProjectInfo;
  readonly members: readonly OverviewMember[];
  readonly recentPages: readonly OverviewPageItem[];
  readonly recentLibraryItems: readonly OverviewLibraryItem[];
  readonly workItems: OverviewWorkSummary;
  readonly milestones: OverviewMilestoneSummary;
  readonly milestoneFocus: readonly OverviewMilestoneFocus[];
  readonly latestProjectUpdate: OverviewProjectUpdate | null;
  readonly experiments: OverviewExperimentSummary;
  readonly library: OverviewCountSummary;
  readonly pages: OverviewCountSummary;
}

// ── Raw Repository Projection Rows (DB-agnostic for Pure Domain) ──────────────

export interface RawOverviewProject {
  readonly id: string;
  readonly name: string;
  readonly identifier: string;
  readonly description: string | null;
  readonly institution: string | null;
  readonly state: {
    readonly name: string;
    readonly group: string;
    readonly color: string;
  } | null;
  readonly startDate: Date | null;
  readonly targetDate: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RawOverviewMember {
  readonly userId: string;
  readonly name: string | null;
  readonly avatarUrl: string | null;
  readonly role: string;
}

export interface RawOverviewPage {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: Date;
}

export interface RawOverviewLibraryItem {
  readonly id: string;
  readonly title: string;
  readonly year: number | null;
  readonly firstAuthor: string | null;
  readonly createdAt: Date;
}

export interface RawOverviewSummary {
  readonly workItems: OverviewWorkSummary;
  readonly milestones: OverviewMilestoneSummary;
  readonly experiments: OverviewExperimentSummary;
  readonly library: OverviewCountSummary;
  readonly pages: OverviewCountSummary;
}

export interface RawOverviewMilestoneFocus {
  readonly id: string;
  readonly name: string;
  readonly targetDate: Date | null;
  readonly status: string;
  readonly workItems: ReadonlyArray<{ completed: boolean }>;
}

export interface RawOverviewProjectUpdate {
  readonly id: string;
  readonly message: string;
  readonly createdAt: Date;
  readonly createdBy: {
    readonly profile: {
      readonly name: string | null;
      readonly avatar: string | null;
    } | null;
  };
}

export const PROJECT_UPDATE_STATUSES = [
  'on_track',
  'at_risk',
  'off_track',
  'paused',
  'completed',
] as const;

export type ProjectUpdateStatus = (typeof PROJECT_UPDATE_STATUSES)[number];

export interface OverviewProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly identifier: string;
  readonly description: string;
  readonly institution: string | null;
  readonly startDate: string | null;
  readonly targetDate: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OverviewStatusUpdate {
  readonly id: string;
  readonly status: ProjectUpdateStatus;
  readonly message: string;
  readonly createdAt: string;
  readonly author: {
    readonly id: string;
    readonly name: string;
    readonly avatarUrl: string | null;
  };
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

export interface ProjectOverview {
  readonly project: OverviewProjectInfo;
  readonly latestUpdate: OverviewStatusUpdate | null;
  readonly members: readonly OverviewMember[];
  readonly recentPages: readonly OverviewPageItem[];
  readonly recentLibraryItems: readonly OverviewLibraryItem[];
}

// ── Raw Repository Projection Rows (DB-agnostic for Pure Domain) ──────────────

export interface RawOverviewProject {
  readonly id: string;
  readonly name: string;
  readonly identifier: string;
  readonly description: string | null;
  readonly institution: string | null;
  readonly startDate: Date | null;
  readonly targetDate: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface RawOverviewStatusUpdate {
  readonly id: string;
  readonly status: string;
  readonly message: string;
  readonly createdAt: Date;
  readonly authorId: string;
  readonly authorName: string | null;
  readonly authorAvatar: string | null;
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

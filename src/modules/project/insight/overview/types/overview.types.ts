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

export interface ProjectOverview {
  readonly project: OverviewProjectInfo;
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

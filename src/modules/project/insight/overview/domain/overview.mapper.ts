import {
  type OverviewLibraryItem,
  type OverviewMember,
  type OverviewPageItem,
  type ProjectOverview,
  type RawOverviewLibraryItem,
  type RawOverviewMilestoneFocus,
  type RawOverviewProjectUpdate,
  type RawOverviewMember,
  type RawOverviewPage,
  type RawOverviewProject,
  type RawOverviewSummary,
} from '../types/overview.types';

const ROLE_ORDER: Readonly<Record<string, number>> = {
  owner: 0,
  coordinator: 1,
  contributor: 2,
  reviewer: 3,
};

function toDateOnly(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/**
 * Pure O(M + K) assembler for Project Overview (zero Prisma/NestJS dependencies).
 */
export function assembleProjectOverview(input: {
  readonly project: RawOverviewProject;
  readonly members: readonly RawOverviewMember[];
  readonly recentPages: readonly RawOverviewPage[];
  readonly recentLibraryItems: readonly RawOverviewLibraryItem[];
  readonly milestoneFocus: readonly RawOverviewMilestoneFocus[];
  readonly latestProjectUpdate: RawOverviewProjectUpdate | null;
  readonly summary: RawOverviewSummary;
}): ProjectOverview {
  const { summary } = input;
  const members: OverviewMember[] = [...input.members]
    .map((m) => ({
      userId: m.userId,
      name: m.name || 'Team member',
      avatarUrl: m.avatarUrl,
      role: m.role,
    }))
    .sort((a, b) => {
      const aRank = ROLE_ORDER[a.role.toLowerCase()] ?? 9;
      const bRank = ROLE_ORDER[b.role.toLowerCase()] ?? 9;
      return aRank - bRank || a.name.localeCompare(b.name);
    });

  const recentPages: OverviewPageItem[] = input.recentPages.map((p) => ({
    id: p.id,
    title: p.title || 'Untitled',
    status: p.status,
    updatedAt: p.updatedAt.toISOString(),
  }));

  const recentLibraryItems: OverviewLibraryItem[] =
    input.recentLibraryItems.map((item) => ({
      id: item.id,
      title: item.title,
      year: item.year,
      firstAuthor: item.firstAuthor,
      createdAt: item.createdAt.toISOString(),
    }));

  const milestoneFocus = input.milestoneFocus.map((milestone) => ({
    id: milestone.id,
    name: milestone.name,
    targetDate: milestone.targetDate?.toISOString().slice(0, 10) ?? null,
    status: milestone.status,
    totalWorkItems: milestone.workItems.length,
    completedWorkItems: milestone.workItems.filter((item) => item.completed)
      .length,
  }));

  const latestProjectUpdate = input.latestProjectUpdate
    ? {
        id: input.latestProjectUpdate.id,
        message: input.latestProjectUpdate.message,
        createdAt: input.latestProjectUpdate.createdAt.toISOString(),
        author: {
          name: input.latestProjectUpdate.createdBy.profile?.name ?? 'User',
          avatarUrl:
            input.latestProjectUpdate.createdBy.profile?.avatar ?? null,
        },
      }
    : null;

  return {
    project: {
      id: input.project.id,
      name: input.project.name,
      identifier: input.project.identifier,
      description: input.project.description ?? '',
      institution: input.project.institution,
      state: input.project.state,
      startDate: toDateOnly(input.project.startDate),
      targetDate: toDateOnly(input.project.targetDate),
      createdAt: input.project.createdAt.toISOString(),
      updatedAt: input.project.updatedAt.toISOString(),
    },
    members,
    recentPages,
    recentLibraryItems,
    workItems: summary.workItems,
    milestones: summary.milestones,
    milestoneFocus,
    latestProjectUpdate,
    experiments: summary.experiments,
    library: summary.library,
    pages: summary.pages,
  };
}

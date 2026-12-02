import {
  PROJECT_UPDATE_STATUSES,
  type OverviewLibraryItem,
  type OverviewMember,
  type OverviewPageItem,
  type OverviewStatusUpdate,
  type ProjectOverview,
  type ProjectUpdateStatus,
  type RawOverviewLibraryItem,
  type RawOverviewMember,
  type RawOverviewPage,
  type RawOverviewProject,
  type RawOverviewStatusUpdate,
} from '../types/overview.types';

const STATUS_SET: ReadonlySet<string> = new Set(PROJECT_UPDATE_STATUSES);

const ROLE_ORDER: Readonly<Record<string, number>> = {
  owner: 0,
  coordinator: 1,
  contributor: 2,
  reviewer: 3,
};

function normalizeUpdateStatus(status: string): ProjectUpdateStatus {
  const key = status.trim().toLowerCase();
  return STATUS_SET.has(key) ? (key as ProjectUpdateStatus) : 'on_track';
}

function toDateOnly(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/**
 * Pure O(M + K) assembler for Project Overview (zero Prisma/NestJS dependencies).
 */
export function assembleProjectOverview(input: {
  readonly project: RawOverviewProject;
  readonly latestUpdate: RawOverviewStatusUpdate | null;
  readonly members: readonly RawOverviewMember[];
  readonly recentPages: readonly RawOverviewPage[];
  readonly recentLibraryItems: readonly RawOverviewLibraryItem[];
}): ProjectOverview {
  const latestUpdate: OverviewStatusUpdate | null = input.latestUpdate
    ? {
        id: input.latestUpdate.id,
        status: normalizeUpdateStatus(input.latestUpdate.status),
        message: input.latestUpdate.message,
        createdAt: input.latestUpdate.createdAt.toISOString(),
        author: {
          id: input.latestUpdate.authorId,
          name: input.latestUpdate.authorName || 'Team member',
          avatarUrl: input.latestUpdate.authorAvatar,
        },
      }
    : null;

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

  return {
    project: {
      id: input.project.id,
      name: input.project.name,
      identifier: input.project.identifier,
      description: input.project.description ?? '',
      institution: input.project.institution,
      startDate: toDateOnly(input.project.startDate),
      targetDate: toDateOnly(input.project.targetDate),
      createdAt: input.project.createdAt.toISOString(),
      updatedAt: input.project.updatedAt.toISOString(),
    },
    latestUpdate,
    members,
    recentPages,
    recentLibraryItems,
  };
}

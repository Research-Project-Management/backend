/**
 * Project Archive Domain Types & Discriminated Unions (Matt Pocock style)
 */

import {
  EnrichedProject,
  ProjectWithMembers,
} from '../../core/types/project.type';

export type { EnrichedProject, ProjectWithMembers };

export const ARCHIVE_ENTITY_TYPES = ['work-items', 'pages'] as const;
export type ArchiveEntityType = (typeof ARCHIVE_ENTITY_TYPES)[number];
export type ArchiveQueryTab = 'all' | ArchiveEntityType;

export interface ProjectLookupSummary {
  id: string;
  name: string;
  identifier: string | null;
  isArchived: boolean;
  isActive: boolean;
}

export interface ArchivedWorkItemSummary {
  id: string;
  identifier: string | null;
  title: string;
  priority: string | null;
  stateId: string | null;
  stateGroup: string | null;
  completed: boolean;
  archivedAt: Date | string | null;
  updatedAt: Date | string;
  projectId: string;
  assignee: {
    id: string;
    email: string | null;
    name: string | null;
    avatar: string | null;
  } | null;
}

export interface ArchivedPageSummary {
  id: string;
  title: string;
  description: string;
  status: string;
  path: string;
  projectId: string;
  version: number;
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface ArchiveCursorMeta {
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ArchivePageSlice<T> extends ArchiveCursorMeta {
  items: T[];
}

export interface ArchiveCounts {
  workItems: number;
  pages: number;
  total: number;
}

export interface ProjectScopedArchivesResult {
  projectId: string;
  workItems: ArchivedWorkItemSummary[];
  pages: ArchivedPageSummary[];
  counts: ArchiveCounts;
  pagination: {
    workItems: ArchiveCursorMeta;
    pages: ArchiveCursorMeta;
  };
}

export type ArchiveMutationOutcome =
  | {
      kind: 'archive';
      success: true;
      archivedWorkItems: number;
      archivedPages: number;
      message: string;
    }
  | {
      kind: 'restore';
      success: true;
      restoredWorkItems: number;
      restoredPages: number;
      message: string;
    }
  | {
      kind: 'delete';
      success: true;
      deletedWorkItems: number;
      deletedPages: number;
      message: string;
    };

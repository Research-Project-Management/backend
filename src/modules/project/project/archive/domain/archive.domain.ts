import {
  DomainBadRequestError,
  DomainNotFoundError,
} from '@/core/errors/domain-error';
import type { Role } from '@/modules/identity/authz/domain/role.enum';
import {
  calculateProjectPermissions,
  sanitizeProjectSettingsForRole,
} from '../../core/utils/permission.util';
import {
  ArchivedWorkItemSummary,
  EnrichedProject,
  ProjectLookupSummary,
  ProjectWithMembers,
} from '../types/archive.types';

export function assertProjectArchiveTransition(
  project: ProjectLookupSummary | null,
  projectId: string,
  targetArchived: boolean,
): asserts project is ProjectLookupSummary {
  if (!project)
    throw new DomainNotFoundError(`Project with ID "${projectId}" not found`);
  if (targetArchived && project.isArchived)
    throw new DomainBadRequestError('Project is already archived');
  if (!targetArchived && !project.isArchived)
    throw new DomainBadRequestError('Project is not archived');
}

export function enrichArchivedProjectsForUser(
  projects: ProjectWithMembers[],
  userId: string,
  membershipMap: ReadonlyMap<string, Role | `${Role}`>,
  favoriteIds: ReadonlySet<string> = new Set(),
): EnrichedProject[] {
  return projects.map((project) => {
    const yourRole =
      membershipMap.get(project.id) ||
      project.members?.find((member) => member.userId === userId)?.role ||
      'reviewer';
    return {
      ...project,
      settings: sanitizeProjectSettingsForRole(project.settings, yourRole),
      yourRole,
      permissions: calculateProjectPermissions(
        yourRole,
        project.isActive,
        project.isArchived,
      ),
      isFavorite: favoriteIds.has(project.id),
      projectLabelsList: project.labels?.map((label) => label.label) || [],
    };
  });
}

export function mapArchivedWorkItemSummary(raw: {
  id: string;
  identifier: string | null;
  title: string;
  priority: string | null;
  stateId: string | null;
  completed?: boolean;
  archivedAt: Date | null;
  updatedAt: Date;
  spaceId: string;
  state?: { group: string } | null;
  assignee?: {
    id: string;
    email: string | null;
    profile?: { name: string | null; avatar: string | null } | null;
  } | null;
}): ArchivedWorkItemSummary {
  return {
    id: raw.id,
    identifier: raw.identifier,
    title: raw.title,
    priority: raw.priority,
    stateId: raw.stateId,
    stateGroup: raw.state?.group ?? null,
    completed: raw.state?.group === 'completed',
    archivedAt: raw.archivedAt ? raw.archivedAt.toISOString() : null,
    updatedAt: raw.updatedAt.toISOString(),
    spaceId: raw.spaceId,
    assignee: raw.assignee
      ? {
          id: raw.assignee.id,
          email: raw.assignee.email,
          name: raw.assignee.profile?.name ?? null,
          avatar: raw.assignee.profile?.avatar ?? null,
        }
      : null,
  };
}

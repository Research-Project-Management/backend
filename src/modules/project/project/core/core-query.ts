import { Role } from '@prisma/client';
import { CoreRepository } from './core.repository';
import { ProjectQueryDto } from './dto/query.dto';
import { EnrichedProject, ProjectWithMembers } from './types/project.type';
import {
  calculateProjectPermissions,
  sanitizeProjectSettingsForRole,
} from './utils/permission.util';

export function resolveUserRoleInProject(
  project: {
    createdById?: string;
    members?: Array<{ userId: string; role?: string }>;
  } | null,
  userId?: string,
): Role {
  if (!userId || !project) return Role.reviewer;
  const member = project.members?.find((item) => item.userId === userId);
  if (member?.role) return member.role as Role;
  if (project.createdById === userId) return Role.owner;
  return Role.reviewer;
}

export async function findUserProjects(
  repository: CoreRepository,
  userId: string,
  query?: ProjectQueryDto,
): Promise<{
  projects: EnrichedProject[];
  myProjects: EnrichedProject[];
  sharedProjects: EnrichedProject[];
  total: number;
}> {
  let projects = await repository.findProjectsByUser(userId, query);
  if (query?.search?.trim()) {
    const search = query.search.trim().toLowerCase();
    projects = projects.filter(
      (project) =>
        project.name.toLowerCase().includes(search) ||
        project.identifier?.toLowerCase().includes(search) ||
        project.description?.toLowerCase().includes(search) ||
        project.institution?.toLowerCase().includes(search),
    );
  }

  const [membershipMap, favoriteIds] = await Promise.all([
    repository.findMembershipsForUser(
      projects
        .filter((project) => project.createdById !== userId)
        .map((project) => project.id),
      userId,
    ),
    repository.findUserFavoriteProjectIds?.(userId) ??
      Promise.resolve(new Set<string>()),
  ]);
  const enrich = (project: ProjectWithMembers): EnrichedProject => {
    const yourRole =
      project.createdById === userId
        ? Role.owner
        : membershipMap.get(project.id) ||
          project.members?.find((member) => member.userId === userId)?.role ||
          Role.reviewer;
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
  };
  const enrichedProjects = projects.map(enrich);
  return {
    projects: enrichedProjects,
    myProjects: enrichedProjects.filter(
      (project) => project.createdById === userId,
    ),
    sharedProjects: enrichedProjects.filter(
      (project) => project.createdById !== userId,
    ),
    total: enrichedProjects.length,
  };
}

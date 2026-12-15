import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityType, Role } from '@prisma/client';
import { isUuid } from '@/core';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { CoreRepository } from './core.repository';
import { EnrichedProject, ProjectWithMembers } from './types/project.type';
import {
  calculateProjectPermissions,
  sanitizeProjectSettingsForRole,
} from './utils/permission.util';

export type ProjectLifecycleDependencies = {
  repository: CoreRepository;
  invalidateCache: (projectId: string, userIds: string[]) => Promise<void>;
  emit?: (event: DomainActivityEvent) => void;
  emitPermanentDelete?: (event: { projectId: string; actorId: string }) => void;
};

function memberIds(project: ProjectWithMembers, userId: string): string[] {
  return Array.from(
    new Set([
      userId,
      project.createdById,
      ...(project.members?.map((member) => member.userId) ?? []),
    ]),
  );
}

function emitDeleted(
  emit: ProjectLifecycleDependencies['emit'],
  projectId: string,
  actorId: string,
) {
  emit?.(
    new DomainActivityEvent({
      entityType: EntityType.project,
      entityId: projectId,
      verb: 'deleted',
      actorId,
      projectId,
    }),
  );
}

function assertOwner(project: ProjectWithMembers, userId: string) {
  const owner =
    project.createdById === userId ||
    project.members?.some(
      (member) => member.userId === userId && member.role === Role.owner,
    );
  if (!owner)
    throw new ForbiddenException('Only project owner can delete project');
}

export async function permanentlyDeleteProject(
  deps: ProjectLifecycleDependencies,
  projectId: string,
  userId: string,
): Promise<{ message: string }> {
  if (!isUuid(projectId))
    throw new BadRequestException('Invalid projectId UUID');
  const project = deps.repository.findProjectByIdIncludingDeleted
    ? await deps.repository.findProjectByIdIncludingDeleted(projectId)
    : await deps.repository.findProjectById(projectId);
  if (!project) throw new NotFoundException(`Project ${projectId} not found`);
  assertOwner(project, userId);
  await deps.repository.permanentDeleteProject(projectId);
  await deps.invalidateCache(projectId, memberIds(project, userId));
  emitDeleted(deps.emit, projectId, userId);
  deps.emitPermanentDelete?.({ projectId, actorId: userId });
  return { message: 'Project permanently deleted' };
}

export async function softDeleteProject(
  deps: ProjectLifecycleDependencies,
  projectId: string,
  userId: string,
): Promise<{ message: string }> {
  const project = await deps.repository.findProjectById(projectId, userId);
  if (!project) throw new NotFoundException(`Project ${projectId} not found`);
  assertOwner(project, userId);
  await deps.repository.softDeleteProject(projectId);
  await deps.invalidateCache(projectId, memberIds(project, userId));
  emitDeleted(deps.emit, projectId, userId);
  return { message: 'Project moved to trash successfully' };
}

export async function restoreProject(
  deps: ProjectLifecycleDependencies,
  projectId: string,
  userId: string,
): Promise<{ message: string; project: EnrichedProject }> {
  if (!isUuid(projectId))
    throw new BadRequestException('Invalid projectId UUID');
  const existing = deps.repository.findProjectByIdIncludingDeleted
    ? await deps.repository.findProjectByIdIncludingDeleted(projectId)
    : null;
  if (!existing)
    throw new NotFoundException(`Project ${projectId} not found in trash`);
  if (!existing.deletedAt)
    throw new BadRequestException('Project is not in trash');
  assertOwner(existing, userId);

  const restored = await deps.repository.restoreProject(projectId);
  await deps.invalidateCache(projectId, memberIds(restored, userId));
  const yourRole =
    restored.createdById === userId
      ? Role.owner
      : restored.members?.find((member) => member.userId === userId)?.role ||
        Role.reviewer;
  const isFavorite =
    (await deps.repository.isProjectFavoritedByUser?.(projectId, userId)) ??
    false;
  return {
    message: 'Project restored successfully',
    project: {
      ...restored,
      settings: sanitizeProjectSettingsForRole(restored.settings, yourRole),
      yourRole,
      isFavorite,
      permissions: calculateProjectPermissions(
        yourRole,
        restored.isActive,
        restored.isArchived,
      ),
    },
  };
}

export async function findTrashedProjects(
  repository: CoreRepository,
  userId: string,
): Promise<EnrichedProject[]> {
  const [projects, favoriteIds] = await Promise.all([
    repository.findTrashedProjectsByUser(userId),
    repository.findUserFavoriteProjectIds?.(userId) ??
      Promise.resolve(new Set<string>()),
  ]);
  return projects.map((project) => {
    const yourRole =
      project.createdById === userId
        ? Role.owner
        : project.members?.find((member) => member.userId === userId)?.role ||
          Role.reviewer;
    return {
      ...project,
      settings: sanitizeProjectSettingsForRole(project.settings, yourRole),
      yourRole,
      isFavorite: favoriteIds.has(project.id),
      permissions: calculateProjectPermissions(
        yourRole,
        project.isActive,
        project.isArchived,
      ),
    };
  });
}

import { NotFoundException } from '@nestjs/common';
import { CoreRepository } from './core.repository';
import { AllocatedIdentifier, ProjectWithMembers } from './types/project.type';
import { deriveProjectPrefix } from './utils/identifier.util';

export async function assertProjectExists(
  repository: CoreRepository,
  projectId: string,
): Promise<ProjectWithMembers> {
  const project = await repository.findProjectById(projectId);
  if (!project) throw new NotFoundException(`Project not found: ${projectId}`);
  return project;
}

export function isProjectMember(
  repository: CoreRepository,
  projectId: string,
  userId: string,
) {
  return repository.isProjectMember(projectId, userId);
}

export function getProjectSettings(
  repository: CoreRepository,
  projectId: string,
) {
  return repository.getProjectSettings(projectId);
}

export function allocateWorkItemIdentifier(
  repository: CoreRepository,
  projectId: string,
): Promise<AllocatedIdentifier> {
  return repository.allocateWorkItemIdentifier(projectId);
}

export async function getProjectPrefix(
  repository: CoreRepository,
  projectId: string,
): Promise<string> {
  const project = await assertProjectExists(repository, projectId);
  return deriveProjectPrefix(project.identifier, project.name);
}

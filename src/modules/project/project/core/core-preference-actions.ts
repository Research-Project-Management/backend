import { CoreRepository } from './core.repository';

export type PreferenceActionDependencies = {
  repository: CoreRepository;
  invalidateCache: (projectId: string, userIds: string[]) => Promise<void>;
};

export async function toggleFavorite(
  deps: PreferenceActionDependencies,
  projectId: string,
  userId: string,
  desiredState?: boolean,
) {
  const isFavorite = await deps.repository.toggleProjectFavorite(
    projectId,
    userId,
    desiredState,
  );
  await deps.invalidateCache(projectId, [userId]);
  return { projectId, isFavorite };
}

export function getProjectLabels(
  repository: CoreRepository,
  projectId: string,
) {
  return repository.findAssignedProjectLabels(projectId);
}

export async function assignProjectLabels(
  deps: PreferenceActionDependencies,
  projectId: string,
  userId: string,
  labelIds: string[],
) {
  const labels = await deps.repository.syncAssignedProjectLabels(
    projectId,
    userId,
    labelIds,
  );
  await deps.invalidateCache(projectId, [userId]);
  return labels;
}

export async function removeProjectLabel(
  deps: PreferenceActionDependencies,
  projectId: string,
  userId: string,
  labelId: string,
) {
  const labels = await deps.repository.removeAssignedProjectLabel(
    projectId,
    labelId,
  );
  await deps.invalidateCache(projectId, [userId]);
  return labels;
}

export const EXPERIMENTS_ACCESS_PORT = Symbol('EXPERIMENTS_ACCESS_PORT');

export interface ResolvedExperimentSpaceAccess {
  readonly spaceId: string;
  readonly projectId: string | null;
}

export interface ExperimentsAccessPort {
  resolveReadAccess(
    userId: string,
    rawSpaceId: string,
  ): Promise<ResolvedExperimentSpaceAccess | null>;
  resolveProjectSpaceId(projectId: string): Promise<string | null>;
  invalidateProjectAccessCache(
    projectId: string,
    userId: string,
  ): Promise<void>;
}

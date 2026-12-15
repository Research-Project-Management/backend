import { Injectable } from '@nestjs/common';
import { ArtifactService } from './artifacts/artifact.service';
import { ExperimentsAccessService } from './core/access.service';
import { ExperimentService } from './core/experiment.service';
import type {
  ArtifactKind,
  RunSortField,
  RunStatus,
  SortDirection,
} from './core/types/experiments.type';
import { GovernanceService } from './governance/governance.service';
import { AnalyticsService } from './runs/analytics.service';
import { RunService } from './runs/run.service';

export const EXPERIMENTS_FACADE = Symbol('EXPERIMENTS_FACADE');

@Injectable()
export class ExperimentsFacade {
  constructor(
    private readonly accessService: ExperimentsAccessService,
    private readonly experimentService: ExperimentService,
    private readonly runService: RunService,
    private readonly analyticsService: AnalyticsService,
    private readonly artifactService: ArtifactService,
    private readonly governanceService: GovernanceService,
  ) {}

  resolveSpaceAccess(
    userId: string,
    rawSpaceId: string,
    action: 'read' | 'write' = 'read',
  ): Promise<string> {
    return this.accessService.resolveSpaceAccess(userId, rawSpaceId, action);
  }

  listExperiments(spaceId: string, includeDeleted = false) {
    return this.experimentService.list(spaceId, includeDeleted);
  }

  getExperimentById(spaceId: string, experimentId: string) {
    return this.experimentService.getById(spaceId, experimentId);
  }

  listRuns(
    spaceId: string,
    options?: {
      experimentId?: string;
      sweepId?: string;
      status?: RunStatus;
      search?: string;
      sortBy?: RunSortField;
      sortDir?: SortDirection;
      limit?: number;
      offset?: number;
    },
  ) {
    return this.runService.list({
      spaceId,
      experimentId: options?.experimentId,
      sweepId: options?.sweepId,
      status: options?.status,
      search: options?.search,
      sortBy: options?.sortBy,
      sortDir: options?.sortDir,
      limit: options?.limit,
      offset: options?.offset,
    });
  }

  getRunFacets(spaceId: string, experimentId?: string) {
    return this.runService.getFacets(spaceId, experimentId);
  }

  getRunById(spaceId: string, runId: string) {
    return this.runService.getById(spaceId, runId);
  }

  compareRuns(
    spaceId: string,
    runIds: readonly string[],
    options?: Parameters<AnalyticsService['compare']>[2],
  ) {
    return this.analyticsService.compare(spaceId, runIds, options);
  }

  exportRunsLatex(
    spaceId: string,
    runIds: readonly string[],
    options: Parameters<AnalyticsService['exportLatex']>[2],
  ) {
    return this.analyticsService.exportLatex(spaceId, runIds, options);
  }

  listArtifacts(spaceId: string, kind?: ArtifactKind) {
    return this.artifactService.list(spaceId, kind);
  }

  listCapsules(spaceId: string, runId?: string) {
    return this.governanceService.listCapsules(spaceId, runId);
  }

  analyzeSweep(spaceId: string, sweepId: string) {
    return this.governanceService.analyzeSweep(spaceId, sweepId);
  }
}

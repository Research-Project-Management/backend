import { Injectable } from '@nestjs/common';
import { ArtifactService } from './artifacts/artifact.service';
import { ExperimentService } from './core/experiment.service';
import type { ArtifactKind, RunStatus } from './core/types/experiments.type';
import { GovernanceService } from './governance/governance.service';
import { AnalyticsService } from './runs/analytics.service';
import { RunService } from './runs/run.service';

export const EXPERIMENTS_FACADE = Symbol('EXPERIMENTS_FACADE');

@Injectable()
export class ExperimentsFacade {
  constructor(
    private readonly experimentService: ExperimentService,
    private readonly runService: RunService,
    private readonly analyticsService: AnalyticsService,
    private readonly artifactService: ArtifactService,
    private readonly governanceService: GovernanceService,
  ) {}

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
      limit: options?.limit,
      offset: options?.offset,
    });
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

import { Injectable } from '@nestjs/common';
import { ExperimentService } from './core/experiment.service';
import { RunService } from './runs/run.service';

export const EXPERIMENTS_FACADE = Symbol('EXPERIMENTS_FACADE');

@Injectable()
export class ExperimentsFacade {
  constructor(
    private readonly experimentService: ExperimentService,
    private readonly runService: RunService,
  ) {}

  listExperiments(spaceId: string) {
    return this.experimentService.list(spaceId);
  }

  getRunById(spaceId: string, runId: string) {
    return this.runService.getById(spaceId, runId);
  }
}

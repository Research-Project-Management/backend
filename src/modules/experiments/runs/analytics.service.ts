import { Injectable } from '@nestjs/common';
import {
  asExperimentId,
  asRunId,
  parseMetricMap,
  parseParamMap,
  type RunSummary,
} from '../core/types/experiments.type';
import {
  compareRuns,
  exportRunsToLatex,
  type CompareRunsOptions,
  type LatexExportOptions,
} from './domain/analytics.domain';
import { RunRepository } from './run.repository';

function toRunSummary(row: {
  id: string;
  experimentId: string;
  name: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  isBaseline: boolean;
  isSota: boolean;
  hyperparameters: unknown;
  summaryMetrics: unknown;
}): RunSummary {
  return {
    id: asRunId(row.id),
    experimentId: asExperimentId(row.experimentId),
    name: row.name,
    status: row.status,
    isBaseline: row.isBaseline,
    isSota: row.isSota,
    hyperparameters: parseParamMap(row.hyperparameters),
    summaryMetrics: parseMetricMap(row.summaryMetrics),
  };
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly runRepo: RunRepository) {}

  async compare(
    spaceId: string,
    runIds: readonly string[],
    options?: CompareRunsOptions,
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    return compareRuns(rows.map(toRunSummary), options);
  }

  async exportLatex(
    spaceId: string,
    runIds: readonly string[],
    options: LatexExportOptions,
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const latex = exportRunsToLatex(rows.map(toRunSummary), options);
    return { latex, runCount: rows.length };
  }
}

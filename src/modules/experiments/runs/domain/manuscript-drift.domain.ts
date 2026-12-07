// ============================================================================
// Pure Domain: Living Manuscript Table Provenance & Stale-Data Drift Detection
// ============================================================================

import type {
  MetricDirection,
  RunSummary,
} from '../../core/types/experiments.type';
import { resolveMetricDirection } from './metric-direction.domain';

export type ManuscriptDriftStatus =
  'up_to_date' | 'trashed_run' | 'metrics_changed' | 'new_sota_available';

export interface ManuscriptDriftEvaluation {
  readonly driftStatus: ManuscriptDriftStatus;
  readonly driftSummary: string;
  readonly missingOrTrashedRunIds: readonly string[];
  readonly candidateBetterRunIds: readonly string[];
}

export function evaluateManuscriptSyncDrift(params: {
  syncedRunIds: readonly string[];
  metricKeys: readonly string[];
  metricDirections?: Readonly<Record<string, MetricDirection>>;
  syncedContentHash: string;
  regeneratedContentHash: string;
  activeSyncedRuns: readonly RunSummary[];
  allExperimentCompletedRuns: readonly RunSummary[];
}): ManuscriptDriftEvaluation {
  const activeIdSet = new Set<string>(
    params.activeSyncedRuns
      .filter((r) => r.status !== 'failed')
      .map((r) => r.id),
  );
  const missingOrTrashedRunIds = params.syncedRunIds.filter(
    (rid) => !activeIdSet.has(rid),
  );

  if (missingOrTrashedRunIds.length > 0) {
    return {
      driftStatus: 'trashed_run',
      driftSummary: `${missingOrTrashedRunIds.length} source run(s) in this table were deleted or marked failed.`,
      missingOrTrashedRunIds,
      candidateBetterRunIds: [],
    };
  }

  if (params.regeneratedContentHash !== params.syncedContentHash) {
    return {
      driftStatus: 'metrics_changed',
      driftSummary:
        'Summary metrics or hyperparameters of synced runs changed since the last manuscript sync.',
      missingOrTrashedRunIds: [],
      candidateBetterRunIds: [],
    };
  }

  // Check if any newer completed run in the same experiment beats the synced table's best
  const syncedSet = new Set<string>(params.syncedRunIds);
  const candidateBetter = new Set<string>();

  for (const key of params.metricKeys) {
    const dir = resolveMetricDirection(key, params.metricDirections);
    const syncedVals = params.activeSyncedRuns
      .map((r) => r.summaryMetrics[key])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (syncedVals.length === 0) continue;

    const syncedBest =
      dir === 'minimize' ? Math.min(...syncedVals) : Math.max(...syncedVals);

    for (const candidate of params.allExperimentCompletedRuns) {
      if (syncedSet.has(candidate.id)) continue;
      const val = candidate.summaryMetrics[key];
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      const beatsSynced =
        dir === 'minimize' ? val < syncedBest - 1e-9 : val > syncedBest + 1e-9;
      if (beatsSynced) {
        candidateBetter.add(candidate.id);
      }
    }
  }

  if (candidateBetter.size > 0) {
    return {
      driftStatus: 'new_sota_available',
      driftSummary: `${candidateBetter.size} newer completed run(s) achieved better metrics than the table currently in manuscript.`,
      missingOrTrashedRunIds: [],
      candidateBetterRunIds: Array.from(candidateBetter),
    };
  }

  return {
    driftStatus: 'up_to_date',
    driftSummary: 'Table matches live experiment ledger.',
    missingOrTrashedRunIds: [],
    candidateBetterRunIds: [],
  };
}

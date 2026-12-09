import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  REALTIME_CORE_DEFAULTS,
  RealtimeConfigService,
  parsePositiveInt,
  type RateLimitBudget,
} from '../../core/config';
import type { WsRateLimitPolicy } from '../../core/rate-limit';
import {
  formatExperimentRunRoom,
  formatExperimentSpaceRoom,
} from '../../core/rooms';

export const EXPERIMENTS_DOMAIN_EVENTS = {
  // Level 1: Space-level metadata & lifecycle events
  GROUP_CHANGED: 'experiment.realtime.group_changed',
  RUN_CREATED: 'experiment.realtime.run_created',
  RUN_UPDATED: 'experiment.realtime.run_updated',
  RUN_DELETED: 'experiment.realtime.run_deleted',
  RUN_HEARTBEAT: 'experiment.realtime.run_heartbeat',
  SWEEP_CHANGED: 'experiment.realtime.sweep_changed',
  ARTIFACT_CHANGED: 'experiment.realtime.artifact_changed',
  PROTOCOL_CHANGED: 'experiment.realtime.protocol_changed',
  CAPSULE_CHANGED: 'experiment.realtime.capsule_changed',

  // Level 2: Run-level telemetry streams (metrics, logs, evaluations)
  RUN_METRICS_APPENDED: 'experiment.realtime.run_metrics_appended',
  RUN_LOGS_APPENDED: 'experiment.realtime.run_logs_appended',
  RUN_EVALUATIONS_APPENDED: 'experiment.realtime.run_evaluations_appended',
} as const;

export const EXPERIMENTS_EVENTS = {
  // Inbound (Client -> Server)
  JOIN_SPACE: 'experiments:join_space',
  LEAVE_SPACE: 'experiments:leave_space',
  JOIN_RUN: 'experiments:join_run',
  LEAVE_RUN: 'experiments:leave_run',

  // Outbound Level 1: Space metadata (Server -> Client in exp-space:<spaceId>)
  GROUP_CHANGED: 'experiment:group_changed',
  RUN_CREATED: 'experiment:run_created',
  RUN_UPDATED: 'experiment:run_updated',
  RUN_DELETED: 'experiment:run_deleted',
  RUN_HEARTBEAT: 'experiment:run_heartbeat',
  SWEEP_CHANGED: 'experiment:sweep_changed',
  ARTIFACT_CHANGED: 'experiment:artifact_changed',
  PROTOCOL_CHANGED: 'experiment:protocol_changed',
  CAPSULE_CHANGED: 'experiment:capsule_changed',

  // Outbound Level 2: Run telemetry stream (Server -> Client in exp-run:<spaceId>:<runId>)
  RUN_METRICS: 'experiment:run_metrics',
  RUN_LOGS: 'experiment:run_logs',
  RUN_EVALUATIONS: 'experiment:run_evaluations',

  // Control
  ACCESS_REVOKED: 'experiments:access_revoked',
  ERROR: 'error',
} as const;

export const EXPERIMENTS_ROOMS = {
  space: formatExperimentSpaceRoom,
  run: formatExperimentRunRoom,
} as const;

export type ExperimentsRateBucket = 'joinLeave' | 'runStream';

export const EXPERIMENTS_RATE_CLASS_MAP: Readonly<
  Record<string, ExperimentsRateBucket>
> = Object.freeze({
  [EXPERIMENTS_EVENTS.JOIN_SPACE]: 'joinLeave',
  [EXPERIMENTS_EVENTS.LEAVE_SPACE]: 'joinLeave',
  [EXPERIMENTS_EVENTS.JOIN_RUN]: 'runStream',
  [EXPERIMENTS_EVENTS.LEAVE_RUN]: 'runStream',
});

export function classifyExperimentsEvent(
  eventName: string,
): ExperimentsRateBucket | null {
  return EXPERIMENTS_RATE_CLASS_MAP[eventName] ?? null;
}

export type ExperimentsRateLimitBudgets = Record<
  ExperimentsRateBucket,
  RateLimitBudget
>;

export const EXPERIMENTS_REALTIME_DEFAULTS = {
  rateLimits: {
    joinLeave: { budgetPerSec: 8, burst: 16 },
    runStream: { budgetPerSec: 15, burst: 30 },
  },
  streamCoalesceMs: 150,
  maxBufferedMetricPoints: 500,
  maxBufferedLogEntries: 250,
} as const;

@Injectable()
export class ExperimentsRealtimeConfigService {
  constructor(
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly coreConfig?: RealtimeConfigService,
  ) {}

  public getRateLimitBudgets(): ExperimentsRateLimitBudgets {
    return {
      joinLeave: {
        budgetPerSec: parsePositiveInt(
          this.config?.get<string | number>(
            'EXPERIMENTS_RATE_JOIN_LEAVE_BUDGET',
          ),
          EXPERIMENTS_REALTIME_DEFAULTS.rateLimits.joinLeave.budgetPerSec,
        ),
        burst: parsePositiveInt(
          this.config?.get<string | number>(
            'EXPERIMENTS_RATE_JOIN_LEAVE_BURST',
          ),
          EXPERIMENTS_REALTIME_DEFAULTS.rateLimits.joinLeave.burst,
        ),
      },
      runStream: {
        budgetPerSec: parsePositiveInt(
          this.config?.get<string | number>(
            'EXPERIMENTS_RATE_RUN_STREAM_BUDGET',
          ),
          EXPERIMENTS_REALTIME_DEFAULTS.rateLimits.runStream.budgetPerSec,
        ),
        burst: parsePositiveInt(
          this.config?.get<string | number>(
            'EXPERIMENTS_RATE_RUN_STREAM_BURST',
          ),
          EXPERIMENTS_REALTIME_DEFAULTS.rateLimits.runStream.burst,
        ),
      },
    };
  }

  public getRateLimitPolicy(): WsRateLimitPolicy {
    return {
      classify: classifyExperimentsEvent,
      budgets: this.getRateLimitBudgets(),
      maxThrottledConsecutiveWindows:
        this.coreConfig?.getRateLimiterConfig()
          ?.maxThrottledConsecutiveWindows ??
        REALTIME_CORE_DEFAULTS.rateLimiter.maxThrottledConsecutiveWindows,
    };
  }
}

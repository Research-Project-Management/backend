import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  REALTIME_CORE_DEFAULTS,
  RealtimeConfigService,
  parsePositiveInt,
  type RateLimitBudget,
} from '../../core/config';
import type { WsRateLimitPolicy } from '../../core/rate-limit';
import { formatCallRoom, formatUserRoom } from '../../core/rooms';

export const CALL_EVENTS = {
  INITIATE: 'call:initiate',
  ACCEPT: 'call:accept',
  REJECT: 'call:reject',
  JOIN: 'call:join',
  LEAVE: 'call:leave',
  END: 'call:end',
  SIGNAL: 'call:signal',
  MEDIA_STATE: 'call:media-state',

  INCOMING: 'call:incoming',
  ACCEPTED: 'call:accepted',
  CLAIMED: 'call:claimed',
  REJECTED: 'call:rejected',
  ENDED: 'call:ended',
  PARTICIPANT_JOINED: 'call:participant-joined',
  PARTICIPANT_LEFT: 'call:participant-left',
  HUDDLE_UPDATED: 'call:huddle-updated',
  ERROR: 'error',
} as const;

export const CALL_ROOMS = {
  user: formatUserRoom,
  call: formatCallRoom,
} as const;

export type CallRateBucket = 'lifecycle' | 'signal' | 'media';

export const CALL_RATE_CLASS_MAP: Readonly<Record<string, CallRateBucket>> =
  Object.freeze({
    [CALL_EVENTS.INITIATE]: 'lifecycle',
    [CALL_EVENTS.ACCEPT]: 'lifecycle',
    [CALL_EVENTS.REJECT]: 'lifecycle',
    [CALL_EVENTS.JOIN]: 'lifecycle',
    [CALL_EVENTS.LEAVE]: 'lifecycle',
    [CALL_EVENTS.END]: 'lifecycle',
    [CALL_EVENTS.SIGNAL]: 'signal',
    [CALL_EVENTS.MEDIA_STATE]: 'media',
  });

export function classifyCallEvent(eventName: string): CallRateBucket | null {
  return CALL_RATE_CLASS_MAP[eventName] ?? null;
}

export type CallRateLimitBudgets = Record<CallRateBucket, RateLimitBudget>;

export const CALL_REALTIME_DEFAULTS = {
  timing: {
    ringTimeoutMs: 35_000,
    disconnectGraceMs: 8_000,
  },
  rateLimits: {
    lifecycle: { budgetPerSec: 5, burst: 10 },
    signal: { budgetPerSec: 60, burst: 120 },
    media: { budgetPerSec: 10, burst: 20 },
  },
} as const;

@Injectable()
export class CallRealtimeConfigService {
  constructor(
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly coreConfig?: RealtimeConfigService,
  ) {}

  public getRateLimitBudgets(): CallRateLimitBudgets {
    return {
      lifecycle: {
        budgetPerSec: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_LIFECYCLE_BUDGET'),
          CALL_REALTIME_DEFAULTS.rateLimits.lifecycle.budgetPerSec,
        ),
        burst: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_LIFECYCLE_BURST'),
          CALL_REALTIME_DEFAULTS.rateLimits.lifecycle.burst,
        ),
      },
      signal: {
        budgetPerSec: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_SIGNAL_BUDGET'),
          CALL_REALTIME_DEFAULTS.rateLimits.signal.budgetPerSec,
        ),
        burst: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_SIGNAL_BURST'),
          CALL_REALTIME_DEFAULTS.rateLimits.signal.burst,
        ),
      },
      media: {
        budgetPerSec: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_MEDIA_BUDGET'),
          CALL_REALTIME_DEFAULTS.rateLimits.media.budgetPerSec,
        ),
        burst: parsePositiveInt(
          this.config?.get<string | number>('CALL_RATE_MEDIA_BURST'),
          CALL_REALTIME_DEFAULTS.rateLimits.media.burst,
        ),
      },
    };
  }

  public getRateLimitPolicy(): WsRateLimitPolicy {
    return {
      classify: classifyCallEvent,
      budgets: this.getRateLimitBudgets(),
      maxThrottledConsecutiveWindows:
        this.coreConfig?.getRateLimiterConfig()
          ?.maxThrottledConsecutiveWindows ??
        REALTIME_CORE_DEFAULTS.rateLimiter.maxThrottledConsecutiveWindows,
    };
  }
}

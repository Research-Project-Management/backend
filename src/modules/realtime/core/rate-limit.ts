import { Injectable, Logger, Optional } from '@nestjs/common';
import { Socket } from 'socket.io';
import {
  REALTIME_CORE_DEFAULTS,
  RealtimeConfigService,
  type RateLimitBudget,
} from './config';
import { RealtimeRateLimitedException } from './errors';

export type EventBucketClassifier = (
  eventName: string,
) => string | null | undefined;

export interface WsRateLimitPolicy {
  classify: EventBucketClassifier;
  budgets: Readonly<Record<string, RateLimitBudget>>;
  maxThrottledConsecutiveWindows?: number;
}

interface BucketState {
  tokens: number;
  lastRefill: number;
}

interface SocketRateState {
  buckets: Map<string, BucketState>;
  consecutiveThrottledWindows: number;
  lastThrottledWindow: number;
  lastActive: number;
}

@Injectable()
export class WsRateLimiter {
  private readonly logger = new Logger(WsRateLimiter.name);
  private readonly socketStates = new Map<string, SocketRateState>();
  private lastBucketPruneAt = 0;

  constructor(@Optional() private readonly config?: RealtimeConfigService) {}

  private pruneStaleHeadSockets(
    now: number,
    staleCutoff: number,
    maxTrackedSockets: number,
  ): void {
    const maxHeadSteps = 4;
    let steps = 0;
    while (steps < maxHeadSteps && this.socketStates.size > 0) {
      const head = this.socketStates.entries().next().value;
      if (!head) break;
      const [oldestKey, oldestState] = head;
      if (oldestState.lastActive < staleCutoff) {
        this.socketStates.delete(oldestKey);
        steps++;
      } else {
        break;
      }
    }
    if (maxTrackedSockets > 0) {
      while (this.socketStates.size >= maxTrackedSockets) {
        const oldestKey = this.socketStates.keys().next().value;
        if (oldestKey === undefined) break;
        this.socketStates.delete(oldestKey);
      }
    }
  }

  public consumeOrThrow(
    client: Socket,
    eventName: string,
    policy?: WsRateLimitPolicy,
  ): void {
    if (!policy) {
      return;
    }

    const bucketKey = policy.classify(eventName);
    if (!bucketKey) {
      return;
    }

    const budgetConfig = policy.budgets[bucketKey];
    if (!budgetConfig) {
      return;
    }

    const rlCfg = this.config?.getRateLimiterConfig();
    const maxTrackedSockets =
      rlCfg?.maxTrackedSockets ??
      REALTIME_CORE_DEFAULTS.rateLimiter.maxTrackedSockets;
    const staleSocketTtlMs =
      rlCfg?.staleSocketTtlMs ??
      REALTIME_CORE_DEFAULTS.rateLimiter.staleSocketTtlMs;
    const maxConsecutive =
      policy.maxThrottledConsecutiveWindows ??
      rlCfg?.maxThrottledConsecutiveWindows ??
      REALTIME_CORE_DEFAULTS.rateLimiter.maxThrottledConsecutiveWindows;

    const { budgetPerSec, burst } = budgetConfig;
    const now = Date.now();
    const staleCutoff = now - staleSocketTtlMs;
    let state = this.socketStates.get(client.id);

    if (state) {
      this.socketStates.delete(client.id);
      if (now - this.lastBucketPruneAt >= 5_000) {
        this.lastBucketPruneAt = now;
        this.pruneStaleHeadSockets(now, staleCutoff, maxTrackedSockets + 1);
      }
    } else {
      this.pruneStaleHeadSockets(now, staleCutoff, maxTrackedSockets);
      state = {
        buckets: new Map<string, BucketState>(),
        consecutiveThrottledWindows: 0,
        lastThrottledWindow: 0,
        lastActive: now,
      };
    }

    state.lastActive = now;
    this.socketStates.set(client.id, state);

    let bucket = state.buckets.get(bucketKey);
    if (!bucket) {
      if (state.buckets.size >= 16) {
        const oldestBucketKey = state.buckets.keys().next().value;
        if (oldestBucketKey !== undefined) {
          state.buckets.delete(oldestBucketKey);
        }
      }
      bucket = {
        tokens: burst,
        lastRefill: now,
      };
      state.buckets.set(bucketKey, bucket);
    }

    const elapsedSec = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(burst, bucket.tokens + elapsedSec * budgetPerSec);
    bucket.lastRefill = now;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return;
    }

    const currentWindow = Math.floor(now / 1000);
    if (state.lastThrottledWindow === currentWindow) {
      // Already counted as throttled within this 1s window
    } else if (state.lastThrottledWindow === currentWindow - 1) {
      state.consecutiveThrottledWindows += 1;
      state.lastThrottledWindow = currentWindow;
    } else {
      state.consecutiveThrottledWindows = 1;
      state.lastThrottledWindow = currentWindow;
    }

    if (state.consecutiveThrottledWindows >= maxConsecutive) {
      this.logger.warn(
        `Socket ${client.id} exceeded rate limits in ${state.consecutiveThrottledWindows} consecutive windows. Disconnecting socket.`,
      );
      this.socketStates.delete(client.id);
      if (typeof client.disconnect === 'function') {
        client.disconnect(true);
      }
    }

    throw new RealtimeRateLimitedException('Too many events');
  }

  public cleanupSocket(socketId: string): void {
    this.socketStates.delete(socketId);
  }
}

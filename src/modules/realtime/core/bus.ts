import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { RedisCacheService, RedisPubSubService } from '@/core';

export const REALTIME_BUS_CHANNEL = 'realtime:service:bus' as const;
export const REALTIME_BUS_MODE = 'REALTIME_BUS_MODE' as const;
export type RealtimeBusMode = 'publisher' | 'subscriber';

export interface ChatReactionBroadcastPayload {
  conversationId: string;
  messageId: string;
  userId: string;
  emoji: string;
  action: 'add' | 'remove';
}

export type RealtimeBusEnvelope =
  | {
      type: 'chat:message';
      conversationId: string;
      message: unknown;
      memberIds?: string[];
    }
  | {
      type: 'chat:reaction';
      conversationId: string;
      payload: ChatReactionBroadcastPayload;
    }
  | {
      type: 'work-item:event';
      spaceId: string;
      event: string;
      payload: Record<string, unknown>;
    }
  | {
      type: 'member:removed';
      spaceId: string;
      projectId?: string;
      userId: string;
    }
  | {
      type: 'pages:project-event';
      spaceId: string;
      event: string;
      payload: unknown;
    }
  | {
      type: 'member:updated';
      spaceId: string;
      projectId?: string;
      userId: string;
      role?: string;
    }
  | {
      type: 'ownership:transferred';
      spaceId: string;
      projectId?: string;
      previousOwnerId?: string;
      newOwnerId?: string;
    }
  | {
      type: 'project:deleted';
      spaceId: string;
      projectId?: string;
    }
  | {
      type: 'experiments:space-event';
      spaceId: string;
      event: string;
      payload: Record<string, unknown>;
    }
  | {
      type: 'experiments:run-stream';
      spaceId: string;
      runId: string;
      event: string;
      payload: Record<string, unknown>;
    };

export type RealtimeBusHandler = (
  envelope: RealtimeBusEnvelope,
) => void | Promise<void>;

interface BusSubscriberClient {
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  subscribe?: (channel: string) => Promise<unknown>;
  quit?: () => Promise<unknown>;
  disconnect?: () => void;
}

@Injectable()
export class RealtimeEventBus implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeEventBus.name);
  private readonly handlers = new Set<RealtimeBusHandler>();
  private subscriber: BusSubscriberClient | null = null;
  private unsubscribePubSub: (() => Promise<void>) | null = null;
  private subscriberReady = false;

  constructor(
    @Optional() private readonly redis?: RedisCacheService,
    @Optional()
    @Inject(REALTIME_BUS_MODE)
    private readonly mode: RealtimeBusMode = 'subscriber',
    @Optional() private readonly pubSub?: RedisPubSubService,
  ) {}

  public getMode(): RealtimeBusMode {
    return this.mode;
  }

  private isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
  }

  private handleIncomingRaw(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as RealtimeBusEnvelope;
      if (parsed && typeof parsed.type === 'string') {
        void this.dispatchLocal(parsed);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Invalid realtime bus payload: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  public async onModuleInit(): Promise<void> {
    if (this.mode === 'publisher') {
      this.subscriberReady = false;
      return;
    }

    if (this.pubSub?.isEnabled()) {
      this.unsubscribePubSub = await this.pubSub.subscribe(
        REALTIME_BUS_CHANNEL,
        (_channel, raw) => this.handleIncomingRaw(raw),
      );
      this.subscriberReady = true;
      return;
    }

    if (!this.redis || !this.redis.isReady()) {
      this.subscriberReady = false;
      if (this.isProduction()) {
        throw new Error('Realtime Redis subscriber is required in production');
      }
      return;
    }

    const baseClient = this.redis.getClient?.();
    if (!baseClient || typeof baseClient.duplicate !== 'function') {
      if (this.isProduction()) {
        throw new Error('Realtime Redis subscriber client is unavailable');
      }
      return;
    }

    try {
      const sub = baseClient.duplicate() as BusSubscriberClient;
      sub.on?.('ready', () => {
        this.subscriberReady = true;
        if (typeof sub.subscribe === 'function') {
          void sub.subscribe(REALTIME_BUS_CHANNEL).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(`Realtime bus re-subscribe error: ${msg}`);
          });
        }
      });
      sub.on?.('close', () => {
        this.subscriberReady = false;
      });
      sub.on?.('error', (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Realtime bus subscriber error: ${msg}`);
      });
      sub.on?.('message', (channel: unknown, raw: unknown) => {
        if (channel !== REALTIME_BUS_CHANNEL || typeof raw !== 'string') {
          return;
        }
        this.handleIncomingRaw(raw);
      });

      if (typeof sub.subscribe === 'function') {
        await sub.subscribe(REALTIME_BUS_CHANNEL);
      }

      this.subscriber = sub;
      this.subscriberReady = true;
    } catch (err: unknown) {
      this.subscriberReady = false;
      this.logger.warn(
        `Failed to initialize Redis realtime bus subscriber: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (this.isProduction()) throw err;
    }
  }

  public async onModuleDestroy(): Promise<void> {
    this.subscriberReady = false;
    this.handlers.clear();

    const unsubPubSub = this.unsubscribePubSub;
    this.unsubscribePubSub = null;
    if (unsubPubSub) {
      await unsubPubSub().catch(() => undefined);
    }

    const sub = this.subscriber;
    this.subscriber = null;
    if (!sub) {
      return;
    }

    try {
      if (typeof sub.quit === 'function') {
        await sub.quit();
      } else {
        sub.disconnect?.();
      }
    } catch {
      sub.disconnect?.();
    }
  }

  public subscribe(handler: RealtimeBusHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  public async publish(envelope: RealtimeBusEnvelope): Promise<void> {
    if (
      this.pubSub?.isReady() &&
      (this.mode === 'publisher' || this.subscriberReady)
    ) {
      const sent = await this.pubSub.publish(
        REALTIME_BUS_CHANNEL,
        JSON.stringify(envelope),
      );
      if (sent) return;
    }

    if (
      this.redis?.isReady() &&
      (this.mode === 'publisher' || this.subscriberReady)
    ) {
      const client = this.redis.getClient?.();
      if (client && typeof client.publish === 'function') {
        try {
          await client.publish(REALTIME_BUS_CHANNEL, JSON.stringify(envelope));
          return;
        } catch (err: unknown) {
          this.logger.warn(
            `Redis realtime bus publish failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    if (this.isProduction()) {
      throw new Error('Realtime Redis transport is unavailable in production');
    }

    await this.dispatchLocal(envelope);
  }

  private async dispatchLocal(envelope: RealtimeBusEnvelope): Promise<void> {
    const handlers = Array.from(this.handlers);
    if (handlers.length === 0) return;

    const results = await Promise.allSettled(
      handlers.map((handler) =>
        Promise.resolve().then(() => handler(envelope)),
      ),
    );
    for (const res of results) {
      if (res.status === 'rejected') {
        const err = res.reason;
        this.logger.warn(
          `Realtime bus handler error for ${envelope.type}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }
}

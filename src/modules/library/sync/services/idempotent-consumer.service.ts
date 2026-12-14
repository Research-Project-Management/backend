import { Injectable, Logger, Optional } from '@nestjs/common';
import { LIBRARY_REDIS_KEYS } from '@/modules/library/core/config/library.config';
import { randomUUID } from 'crypto';
import { RedisCacheService } from '@/core';
import {
  IIdempotentConsumer,
  IdempotentConsumerOptions,
  IdempotentResult,
  getErrorMessage,
  getStringField,
  parseJsonUnknown,
} from '@/modules/library/core';
import { OutboxRepository } from '../repositories/outbox.repository';
import { OutboxMetrics } from './outbox-metrics.service';
import { OutboxDispatcher } from './outbox-dispatcher.service';
import {
  IOutboxEventProcessor,
  OutboxQueueConsumer,
  OutboxBullProcessor,
} from './outbox.processor';

export type {
  IdempotentConsumerOptions,
  IdempotentResult,
  IOutboxEventProcessor,
};
export {
  OutboxMetrics,
  OutboxDispatcher,
  OutboxQueueConsumer,
  OutboxBullProcessor,
};

interface MemoryInboxEntry {
  status: 'processing' | 'completed';
  ownerToken?: string;
  expiresAt: number;
}

/**
 * Idempotent Consumer & Deduplication Log Service (Inbox Pattern).
 *
 * Guarantees exactly-once processing semantics for distributed event subscribers
 * and asynchronous background consumers (such as PDF extraction, OCR, indexing).
 *
 * Employs atomic Redis lease locking (`SET ... NX EX`) with automatic lease heartbeat
 * renewal, durable `LibraryInboxRecord` database fallback, and in-memory LRU cache.
 */
@Injectable()
export class IdempotentConsumerService implements IIdempotentConsumer {
  private readonly logger = new Logger(IdempotentConsumerService.name);

  // In-memory fallback cache
  private readonly memoryStore = new Map<string, MemoryInboxEntry>();
  private static readonly MAX_MEMORY_STORE_SIZE = 5000;
  private static readonly DEFAULT_RETENTION_TTL_SECONDS = 7 * 86400; // 7 days retention

  constructor(
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly outboxRepo?: OutboxRepository,
  ) {}

  /**
   * Generates standardized inbox deduplication key.
   */
  public buildKey(consumer: string, eventId: string): string {
    return LIBRARY_REDIS_KEYS.inbox(consumer, eventId);
  }

  private extractDbIdempotencyKey(key: string): string {
    const prefix = LIBRARY_REDIS_KEYS.inboxPrefix();
    return key.startsWith(prefix) ? key.slice(prefix.length) : key;
  }

  /**
   * Executes a handler idempotently.
   * If the event was already processed, execution is skipped (`ALREADY_COMPLETED`).
   * If the event is currently being processed by another worker, execution is skipped (`IN_FLIGHT`).
   * If execution throws an error, the processing lease is cleared immediately so retries can proceed.
   */
  async executeIdempotent<T>(
    options: IdempotentConsumerOptions<T>,
  ): Promise<IdempotentResult<T>> {
    const {
      consumer,
      eventId,
      leaseTtlSeconds = 300, // 5 minutes processing lock lease
      retentionTtlSeconds = IdempotentConsumerService.DEFAULT_RETENTION_TTL_SECONDS,
      handler,
    } = options;

    const key = this.buildKey(consumer, eventId);
    const ownerToken = randomUUID();

    // 1. Check if already processed or in-flight in Redis / DB / Memory
    const claim = await this.tryAcquireProcessingLease(
      key,
      leaseTtlSeconds,
      ownerToken,
    );

    if (!claim.acquired) {
      this.logger.debug(
        `[IdempotentConsumer] Event ${eventId} for consumer "${consumer}" skipped (${claim.reason}).`,
      );
      return {
        executed: false,
        skipped: true,
        reason: claim.reason,
      };
    }

    // 2. Start periodic lease renewal heartbeat so long-running handlers never lose their lease
    const heartbeatIntervalMs = Math.max(
      1000,
      Math.floor((leaseTtlSeconds * 1000) / 3),
    );
    const heartbeatTimer = setInterval(() => {
      void this.renewProcessingLease(key, leaseTtlSeconds, ownerToken).catch(
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.debug(
            `[IdempotentConsumer] Lease heartbeat renewal failed for ${key}: ${msg}`,
          );
        },
      );
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    // 3. Acquired processing lease - execute handler
    try {
      const result = await handler();
      clearInterval(heartbeatTimer);

      // 4. Mark completed with retention TTL (verified by ownerToken)
      await this.markCompleted(key, retentionTtlSeconds, ownerToken);

      return {
        executed: true,
        skipped: false,
        result,
      };
    } catch (err) {
      clearInterval(heartbeatTimer);
      // 5. On failure, clear lease so BullMQ/Outbox retry can execute
      await this.releaseLease(key, ownerToken);
      this.logger.warn(
        `[IdempotentConsumer] Event ${eventId} failed during execution. Processing lease released for retry.`,
      );
      throw err;
    }
  }

  /**
   * Checks whether an event has already been successfully processed by this consumer.
   */
  async isProcessed(consumer: string, eventId: string): Promise<boolean> {
    const key = this.buildKey(consumer, eventId);

    // 1. Check in-memory store
    const memEntry = this.getMemoryEntry(key);
    if (memEntry && memEntry.status === 'completed') {
      return true;
    }

    // 2. Check Redis if available
    if (this.cache && this.cache.isReady()) {
      try {
        const client = this.cache.getClient();
        if (client) {
          const raw = await client.get(key);
          if (raw) {
            const parsed = parseJsonUnknown(raw);
            return getStringField(parsed, 'status') === 'completed';
          }
        }
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(`Error checking Redis for ${key}: ${errMsg}`);
      }
    }

    // 3. Check durable Inbox record fallback when Redis is unavailable
    if (this.outboxRepo) {
      try {
        const dbKey = `${consumer}:${eventId}`;
        const record = this.outboxRepo.findInboxRecord
          ? await this.outboxRepo.findInboxRecord(consumer, eventId)
          : await this.outboxRepo.findIdempotencyRecord(dbKey);
        if (
          record &&
          record.status === 'completed' &&
          new Date(record.expiresAt).getTime() > Date.now()
        ) {
          return true;
        }
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(`Error checking Inbox record for ${key}: ${errMsg}`);
      }
    }

    return false;
  }

  /**
   * Resets / deletes the inbox record for a specific consumer and event.
   */
  async reset(consumer: string, eventId: string): Promise<void> {
    const key = this.buildKey(consumer, eventId);
    this.memoryStore.delete(key);

    await Promise.all([
      (async () => {
        if (this.cache && this.cache.isReady()) {
          try {
            const client = this.cache.getClient();
            if (client) {
              await client.del(key);
            }
          } catch (err: unknown) {
            const errMsg = getErrorMessage(err, 'Unknown error');
            this.logger.warn(
              `Failed to reset Redis inbox key ${key}: ${errMsg}`,
            );
          }
        }
      })(),
      (async () => {
        if (this.outboxRepo) {
          try {
            if (this.outboxRepo.deleteInboxRecord) {
              await this.outboxRepo.deleteInboxRecord(consumer, eventId);
            } else {
              await this.outboxRepo.deleteIdempotencyRecords(
                `${consumer}:${eventId}`,
              );
            }
          } catch (err: unknown) {
            const errMsg = getErrorMessage(err, 'Unknown error');
            this.logger.debug(
              `Failed to reset Inbox record for ${key}: ${errMsg}`,
            );
          }
        }
      })(),
    ]);
  }

  /**
   * Clears the in-memory store (primarily for unit tests).
   */
  clearMemoryStore(): void {
    this.memoryStore.clear();
  }

  // Internal Lease & State Management

  private async renewProcessingLease(
    key: string,
    leaseTtlSeconds: number,
    ownerToken: string,
  ): Promise<void> {
    const memEntry = this.memoryStore.get(key);
    if (
      memEntry &&
      memEntry.status === 'processing' &&
      (!memEntry.ownerToken || memEntry.ownerToken === ownerToken)
    ) {
      this.setMemoryEntry(key, 'processing', leaseTtlSeconds, ownerToken);
    }

    if (this.cache && this.cache.isReady()) {
      const client = this.cache.getClient();
      if (client && client.eval) {
        try {
          const luaScript = `
            local val = redis.call('GET', KEYS[1])
            if not val then return 0 end
            if string.find(val, 'PROCESSING:' .. ARGV[1] .. ':', 1, true) then
              return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
            end
            return 0
          `;
          await client.eval(
            luaScript,
            1,
            key,
            ownerToken,
            String(leaseTtlSeconds),
          );
          return;
        } catch {
          // Fallback to DB renewal if Redis fails
        }
      }
    }

    if (this.outboxRepo) {
      const dbKey = this.extractDbIdempotencyKey(key);
      const expiresAt = new Date(Date.now() + leaseTtlSeconds * 1000);
      if (typeof this.outboxRepo.renewInboxLease === 'function') {
        await this.outboxRepo.renewInboxLease(dbKey, expiresAt, ownerToken);
      } else {
        await this.outboxRepo.upsertIdempotencyRecord(
          dbKey,
          'processing',
          expiresAt,
        );
      }
    }
  }

  private async tryAcquireProcessingLease(
    key: string,
    leaseTtlSeconds: number,
    ownerToken: string,
  ): Promise<{
    acquired: boolean;
    reason?: 'ALREADY_COMPLETED' | 'IN_FLIGHT';
  }> {
    const now = Date.now();
    const leaseTokenPrefix = `PROCESSING:${ownerToken}:`;

    // 1. Remote Redis path (Distributed atomic lock)
    if (this.cache && this.cache.isReady()) {
      const client = this.cache.getClient();
      if (client) {
        try {
          const leasePayload = JSON.stringify({
            status: 'processing',
            ownerToken,
            token: `${leaseTokenPrefix}${now}`,
            startedAt: now,
          });

          // Atomic SET ... NX EX
          const setRes = await client.set(
            key,
            leasePayload,
            'EX',
            leaseTtlSeconds,
            'NX',
          );

          if (setRes === 'OK') {
            this.setMemoryEntry(key, 'processing', leaseTtlSeconds, ownerToken);
            return { acquired: true };
          }

          // Key already exists — inspect current status
          const existingRaw = await client.get(key);
          if (existingRaw) {
            let existingStatus: string | undefined;
            try {
              existingStatus = getStringField(
                parseJsonUnknown(existingRaw),
                'status',
              );
            } catch (_parseErr) {
              // Malformed JSON lease payload; treat as active in-flight lease
              return { acquired: false, reason: 'IN_FLIGHT' };
            }
            if (existingStatus === 'completed') {
              this.setMemoryEntry(
                key,
                'completed',
                IdempotentConsumerService.DEFAULT_RETENTION_TTL_SECONDS,
              );
              return { acquired: false, reason: 'ALREADY_COMPLETED' };
            }
            this.setMemoryEntry(key, 'processing', leaseTtlSeconds);
            return { acquired: false, reason: 'IN_FLIGHT' };
          }

          const retrySet = await client.set(
            key,
            leasePayload,
            'EX',
            leaseTtlSeconds,
            'NX',
          );
          if (retrySet === 'OK') {
            this.setMemoryEntry(key, 'processing', leaseTtlSeconds, ownerToken);
            return { acquired: true };
          }
          return { acquired: false, reason: 'IN_FLIGHT' };
        } catch (err: unknown) {
          const errMsg = getErrorMessage(err, 'Unknown error');
          this.logger.warn(
            `Redis atomic lease acquisition failed (${errMsg}). Falling back to durable/memory store.`,
          );
        }
      }
    }

    // 2. Durable Inbox / IdempotencyRecord Fallback when Redis is unavailable
    if (this.outboxRepo) {
      try {
        const dbKey = this.extractDbIdempotencyKey(key);
        const expiresAt = new Date(now + leaseTtlSeconds * 1000);
        if (typeof this.outboxRepo.tryAcquireInboxLease === 'function') {
          const dbClaim = await this.outboxRepo.tryAcquireInboxLease(
            dbKey,
            'processing',
            expiresAt,
            ownerToken,
          );
          if (!dbClaim.acquired) {
            if (dbClaim.reason === 'ALREADY_COMPLETED') {
              this.setMemoryEntry(
                key,
                'completed',
                IdempotentConsumerService.DEFAULT_RETENTION_TTL_SECONDS,
              );
              return { acquired: false, reason: 'ALREADY_COMPLETED' };
            }
            this.setMemoryEntry(key, 'processing', leaseTtlSeconds);
            return { acquired: false, reason: 'IN_FLIGHT' };
          }
        } else {
          const existingRecord =
            await this.outboxRepo.findIdempotencyRecord(dbKey);
          if (
            existingRecord &&
            new Date(existingRecord.expiresAt).getTime() > now
          ) {
            if (existingRecord.status === 'completed') {
              this.setMemoryEntry(
                key,
                'completed',
                IdempotentConsumerService.DEFAULT_RETENTION_TTL_SECONDS,
              );
              return { acquired: false, reason: 'ALREADY_COMPLETED' };
            }
            if (
              existingRecord.status === 'processing' ||
              existingRecord.status === 'in_progress'
            ) {
              this.setMemoryEntry(key, 'processing', leaseTtlSeconds);
              return { acquired: false, reason: 'IN_FLIGHT' };
            }
          }
          await this.outboxRepo.upsertIdempotencyRecord(
            dbKey,
            'processing',
            expiresAt,
          );
        }
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(
          `Durable inbox fallback lease check skipped for ${key}: ${errMsg}`,
        );
      }
    }

    // 3. In-Memory Fallback Path
    const memEntry = this.getMemoryEntry(key);
    if (memEntry) {
      if (memEntry.status === 'completed') {
        return { acquired: false, reason: 'ALREADY_COMPLETED' };
      }
      if (memEntry.status === 'processing') {
        return { acquired: false, reason: 'IN_FLIGHT' };
      }
    }

    // Acquire in memory
    this.setMemoryEntry(key, 'processing', leaseTtlSeconds, ownerToken);
    return { acquired: true };
  }

  private async markCompleted(
    key: string,
    retentionTtlSeconds: number,
    ownerToken?: string,
  ): Promise<void> {
    const completedPayload = JSON.stringify({
      status: 'completed',
      ownerToken,
      completedAt: Date.now(),
    });

    const memEntry = this.memoryStore.get(key);
    if (
      !memEntry ||
      !ownerToken ||
      !memEntry.ownerToken ||
      memEntry.ownerToken === ownerToken
    ) {
      this.setMemoryEntry(key, 'completed', retentionTtlSeconds, ownerToken);
    }

    if (this.cache && this.cache.isReady()) {
      const client = this.cache.getClient();
      if (client) {
        try {
          if (ownerToken && client.eval) {
            const luaScript = `
              local val = redis.call('GET', KEYS[1])
              if not val then
                return redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
              end
              if string.find(val, 'PROCESSING:' .. ARGV[1] .. ':', 1, true) then
                return redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
              end
              return nil
            `;
            await client.eval(
              luaScript,
              1,
              key,
              ownerToken,
              completedPayload,
              String(retentionTtlSeconds),
            );
          } else {
            await client.set(key, completedPayload, 'EX', retentionTtlSeconds);
          }
          return;
        } catch (err: unknown) {
          const errMsg = getErrorMessage(err, 'Unknown error');
          this.logger.warn(
            `Failed to mark event completed in Redis: ${errMsg}`,
          );
        }
      }
    }

    if (this.outboxRepo) {
      try {
        const dbKey = this.extractDbIdempotencyKey(key);
        const expiresAt = new Date(Date.now() + retentionTtlSeconds * 1000);
        if (typeof this.outboxRepo.completeInboxLease === 'function') {
          await this.outboxRepo.completeInboxLease(
            dbKey,
            expiresAt,
            ownerToken,
          );
        } else {
          await this.outboxRepo.upsertIdempotencyRecord(
            dbKey,
            'completed',
            expiresAt,
          );
        }
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(
          `Failed to mark durable inbox record completed for ${key}: ${errMsg}`,
        );
      }
    }
  }

  private async releaseLease(key: string, ownerToken?: string): Promise<void> {
    const memEntry = this.memoryStore.get(key);
    if (
      !memEntry ||
      (memEntry.status === 'processing' &&
        (!ownerToken ||
          !memEntry.ownerToken ||
          memEntry.ownerToken === ownerToken))
    ) {
      this.memoryStore.delete(key);
    }

    if (this.cache && this.cache.isReady()) {
      const client = this.cache.getClient();
      if (client) {
        try {
          if (ownerToken && client.eval) {
            const luaScript = `
              local val = redis.call('GET', KEYS[1])
              if not val then return 0 end
              if string.find(val, 'PROCESSING:' .. ARGV[1] .. ':', 1, true) then
                return redis.call('DEL', KEYS[1])
              end
              return 0
            `;
            await client.eval(luaScript, 1, key, ownerToken);
          } else if (ownerToken) {
            const currentRaw = await client.get(key);
            if (
              currentRaw &&
              currentRaw.includes(`PROCESSING:${ownerToken}:`)
            ) {
              await client.del(key);
            }
          } else {
            await client.del(key);
          }
          return;
        } catch (err: unknown) {
          const errMsg = getErrorMessage(err, 'Unknown error');
          this.logger.warn(`Failed to release lease in Redis: ${errMsg}`);
        }
      }
    }

    if (this.outboxRepo) {
      try {
        const dbKey = this.extractDbIdempotencyKey(key);
        await this.outboxRepo.deleteIdempotencyRecords(dbKey, [
          'processing',
          'in_progress',
        ]);
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(
          `Failed to release durable inbox lease for ${key}: ${errMsg}`,
        );
      }
    }
  }

  private getMemoryEntry(key: string): MemoryInboxEntry | null {
    const entry = this.memoryStore.get(key);
    if (!entry) return null;

    if (entry.expiresAt < Date.now()) {
      this.memoryStore.delete(key);
      return null;
    }

    return entry;
  }

  private setMemoryEntry(
    key: string,
    status: 'processing' | 'completed',
    ttlSeconds: number,
    ownerToken?: string,
  ): void {
    if (
      this.memoryStore.size >= IdempotentConsumerService.MAX_MEMORY_STORE_SIZE
    ) {
      const now = Date.now();
      for (const [k, v] of this.memoryStore.entries()) {
        if (v.expiresAt < now) {
          this.memoryStore.delete(k);
        }
      }
      while (
        this.memoryStore.size >= IdempotentConsumerService.MAX_MEMORY_STORE_SIZE
      ) {
        const oldestKey = this.memoryStore.keys().next().value;
        if (!oldestKey) break;
        this.memoryStore.delete(oldestKey);
      }
    }

    this.memoryStore.set(key, {
      status,
      ownerToken,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }
}

import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { LIBRARY_REDIS_KEYS } from '@/modules/library/core/config/library.config';
import { StateRepository } from '@/modules/library/catalog/repositories/state.repository';
import {
  getErrorMessage,
  getNumberField,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

interface BufferedReadingProgress {
  currentPage?: number;
  scrollPosition?: unknown;
  attachmentId?: string;
  lastReadAt?: string;
  lastOpenedAt?: string;
}

function normalizeScrollPositionValue(
  val: unknown,
): Record<string, unknown> | unknown[] | null | undefined {
  if (val === undefined || val === null) return val;
  if (Array.isArray(val)) return val;
  if (isRecord(val)) return val;
  return null;
}

function toBufferedReadingProgress(parsed: unknown): BufferedReadingProgress {
  if (!isRecord(parsed)) return {};
  return {
    currentPage: getNumberField(parsed, 'currentPage'),
    scrollPosition: parsed.scrollPosition,
    attachmentId: getStringField(parsed, 'attachmentId'),
    lastReadAt: getStringField(parsed, 'lastReadAt'),
    lastOpenedAt: getStringField(parsed, 'lastOpenedAt'),
  };
}

@Injectable()
export class ReaderWriteBehindService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReaderWriteBehindService.name);
  private flushTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private readonly FLUSH_INTERVAL_MS = 5000; // Flush coalesced records every 5s
  private readonly BATCH_USER_LIMIT = 50;

  constructor(
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly stateRepository?: StateRepository,
  ) {}

  onModuleInit() {
    // Start periodic background flusher
    this.flushTimer = setInterval(() => {
      void this.flushBatch(this.BATCH_USER_LIMIT);
    }, this.FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  async onModuleDestroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    // Drain remaining dirty buffers synchronously before shutdown
    try {
      await this.flushBatch(500);
    } catch (err) {
      this.logger.warn(`Shutdown drain error: ${getErrorMessage(err)}`);
    }
  }

  /**
   * Fast O(1) in-memory buffer write for high-frequency reader heartbeats.
   * Coalesces rapid scroll events, saving ~95% of database write IOPS.
   */
  async bufferProgress(
    userId: string,
    itemId: string,
    data: {
      currentPage?: number;
      scrollPosition?: unknown;
      attachmentId?: string;
      lastReadAt?: Date;
      lastOpenedAt?: Date;
    },
  ): Promise<boolean> {
    const client = this.cache?.getClient();
    if (!this.cache?.isReady() || !client) {
      // Fallback: If Redis is offline, write directly to database
      if (this.stateRepository) {
        await this.stateRepository.upsertState(userId, itemId, {
          currentPage: data.currentPage,
          scrollPosition: normalizeScrollPositionValue(data.scrollPosition),
          attachmentId: data.attachmentId,
          lastReadAt: data.lastReadAt,
          lastOpenedAt: data.lastOpenedAt,
        });
      }
      return false;
    }

    try {
      const hashKey = LIBRARY_REDIS_KEYS.readerProgress(userId);
      const dirtySetKey = LIBRARY_REDIS_KEYS.readerDirtyUsers();

      const payload: BufferedReadingProgress = {
        currentPage: data.currentPage,
        scrollPosition: data.scrollPosition,
        attachmentId: data.attachmentId,
        lastReadAt: data.lastReadAt
          ? data.lastReadAt.toISOString()
          : new Date().toISOString(),
        lastOpenedAt: data.lastOpenedAt
          ? data.lastOpenedAt.toISOString()
          : undefined,
      };

      const pipeline = client.pipeline();
      pipeline.hset(hashKey, itemId, JSON.stringify(payload));
      pipeline.expire(hashKey, 86400); // 24-hour retention safety net
      pipeline.sadd(dirtySetKey, userId);
      await pipeline.exec();
      return true;
    } catch (err) {
      this.logger.debug(
        `Failed to buffer progress for user ${userId}, falling back to DB: ${getErrorMessage(err)}`,
      );
      if (this.stateRepository) {
        await this.stateRepository.upsertState(userId, itemId, {
          currentPage: data.currentPage,
          scrollPosition: normalizeScrollPositionValue(data.scrollPosition),
          attachmentId: data.attachmentId,
          lastReadAt: data.lastReadAt,
          lastOpenedAt: data.lastOpenedAt,
        });
      }
      return false;
    }
  }

  /**
   * Retrieves any buffered, unflushed reading progress for a user and item.
   */
  async getBufferedProgress(
    userId: string,
    itemId: string,
  ): Promise<BufferedReadingProgress | null> {
    const client = this.cache?.getClient();
    if (!this.cache?.isReady() || !client) return null;

    try {
      const hashKey = LIBRARY_REDIS_KEYS.readerProgress(userId);
      const raw = await client.hget(hashKey, itemId);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return toBufferedReadingProgress(parsed);
    } catch (_err) {
      // Non-fatal: ignore malformed or unreadable buffered progress JSON
      return null;
    }
  }

  /**
   * Removes any buffered reading progress entry after an authoritative DB write.
   */
  async clearBufferedProgress(userId: string, itemId: string): Promise<void> {
    const client = this.cache?.getClient();
    if (!this.cache?.isReady() || !client) return;

    try {
      const hashKey = LIBRARY_REDIS_KEYS.readerProgress(userId);
      await client.hdel(hashKey, itemId);
    } catch (err) {
      this.logger.debug(
        `Failed to clear buffered progress for user ${userId}, item ${itemId}: ${getErrorMessage(err)}`,
      );
    }
  }

  /**
   * Atomically deletes hash fields only if their current Redis value still matches
   * the exact JSON snapshot that was flushed to PostgreSQL (prevents lost updates
   * when a newer heartbeat arrives mid-flush).
   */
  private readonly CAS_HDEL_LUA = `
local deleted = 0
for i = 1, #ARGV, 2 do
  local field = ARGV[i]
  local expected = ARGV[i + 1]
  if redis.call('HGET', KEYS[1], field) == expected then
    redis.call('HDEL', KEYS[1], field)
    deleted = deleted + 1
  end
end
return deleted
`;

  /**
   * Background Flusher: Pops dirty users from the set and flushes their coalesced
   * latest state into PostgreSQL in a clean single pass per item.
   */
  async flushBatch(batchLimit = this.BATCH_USER_LIMIT): Promise<number> {
    if (this.isFlushing || !this.stateRepository) return 0;
    const client = this.cache?.getClient();
    if (!this.cache?.isReady() || !client) return 0;

    this.isFlushing = true;
    let flushedCount = 0;

    try {
      const dirtySetKey = LIBRARY_REDIS_KEYS.readerDirtyUsers();
      // Pop a batch of dirty users atomically
      const dirtyUsers = await client.spop(dirtySetKey, batchLimit);
      if (!dirtyUsers || dirtyUsers.length === 0) return 0;

      const USER_CONCURRENCY = 6;
      const WRITE_CONCURRENCY = 8;

      const flushUser = async (userId: string): Promise<void> => {
        const hashKey = LIBRARY_REDIS_KEYS.readerProgress(userId);
        const allItems = await client.hgetall(hashKey);
        if (!allItems || Object.keys(allItems).length === 0) return;

        const entries = Object.entries(allItems);
        const flushedEntries: Array<[string, string]> = [];

        for (let i = 0; i < entries.length; i += WRITE_CONCURRENCY) {
          const chunk = entries.slice(i, i + WRITE_CONCURRENCY);
          await Promise.all(
            chunk.map(async ([itemId, progressJson]) => {
              try {
                const parsed: unknown = JSON.parse(progressJson);
                const data = toBufferedReadingProgress(parsed);
                await this.stateRepository!.upsertState(userId, itemId, {
                  currentPage: data.currentPage,
                  scrollPosition: normalizeScrollPositionValue(
                    data.scrollPosition,
                  ),
                  attachmentId: data.attachmentId,
                  lastReadAt: data.lastReadAt
                    ? new Date(data.lastReadAt)
                    : undefined,
                  lastOpenedAt: data.lastOpenedAt
                    ? new Date(data.lastOpenedAt)
                    : undefined,
                });
                flushedEntries.push([itemId, progressJson]);
                flushedCount++;
              } catch (writeErr) {
                const errCode =
                  typeof writeErr === 'object' &&
                  writeErr !== null &&
                  'code' in writeErr
                    ? String((writeErr as { code?: unknown }).code)
                    : '';
                const errMsg =
                  writeErr instanceof Error
                    ? writeErr.message
                    : String(writeErr);
                const isPermanentError =
                  writeErr instanceof SyntaxError ||
                  errCode === 'P2003' ||
                  errCode === 'P2025' ||
                  errCode === 'P2023' ||
                  errMsg.includes('invalid input syntax for type uuid');
                if (isPermanentError) {
                  // Evict poison-pill entry so it does not retry forever.
                  flushedEntries.push([itemId, progressJson]);
                }
                this.logger.warn(
                  `Failed flushing progress for user ${userId}, item ${itemId}${isPermanentError ? ' (evicting permanent error)' : ''}: ${errMsg}`,
                );
              }
            }),
          );
        }

        const totalEntries = entries.length;
        let deletedCount = 0;
        if (flushedEntries.length > 0) {
          const luaArgs = flushedEntries.flatMap(([id, json]) => [id, json]);
          const evalResult = await client.eval(
            this.CAS_HDEL_LUA,
            1,
            hashKey,
            ...luaArgs,
          );
          deletedCount = typeof evalResult === 'number' ? evalResult : 0;
        }
        if (
          flushedEntries.length < totalEntries ||
          deletedCount < flushedEntries.length
        ) {
          // Re-queue user so failed items or newer heartbeats written mid-flush are retried.
          await client.sadd(dirtySetKey, userId);
        }
      };

      for (let i = 0; i < dirtyUsers.length; i += USER_CONCURRENCY) {
        await Promise.all(
          dirtyUsers.slice(i, i + USER_CONCURRENCY).map((u) => flushUser(u)),
        );
      }
    } catch (flushErr) {
      this.logger.warn(
        `Error during write-behind flush cycle: ${getErrorMessage(flushErr)}`,
      );
    } finally {
      this.isFlushing = false;
    }

    return flushedCount;
  }
}

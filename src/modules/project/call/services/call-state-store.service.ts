import { Injectable, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core/infrastructure/redis/cache.service';
import { RedisCommandService } from '@/core/infrastructure/redis/command.service';
import type { ActiveCallState } from '../domain/call.types';

const CALL_STATE_TTL_SECONDS = 60 * 60 * 4; // 4 hours max active state TTL

export const CALL_REDIS_KEYS = {
  session: (callId: string) => `call:session:${callId}`,
  userBusy: (userId: string) => `call:user-busy:${userId}`,
  convActive: (conversationId: string) => `call:conv-active:${conversationId}`,
} as const;

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

@Injectable()
export class CallStateStoreService {
  private readonly redisCommand: RedisCommandService | null;
  private readonly memSessions = new Map<
    string,
    MemoryEntry<ActiveCallState>
  >();
  private readonly memUserBusy = new Map<string, MemoryEntry<string>>();
  private readonly memConvActive = new Map<string, MemoryEntry<string>>();

  constructor(
    @Optional() private readonly redisCache?: RedisCacheService,
    @Optional() redisCommand?: RedisCommandService,
  ) {
    this.redisCommand =
      redisCommand ?? (redisCache ? new RedisCommandService(redisCache) : null);
  }

  public async setSession(state: ActiveCallState): Promise<void> {
    this.setMem(this.memSessions, state.callId, state);
    const key = CALL_REDIS_KEYS.session(state.callId);
    await this.redisCommand?.withClient(`call:setSession:${key}`, (client) =>
      client.set(key, JSON.stringify(state), 'EX', CALL_STATE_TTL_SECONDS),
    );
  }

  public async getSession(callId: string): Promise<ActiveCallState | null> {
    const key = CALL_REDIS_KEYS.session(callId);
    const raw = await this.redisCommand?.withClient(
      `call:getSession:${key}`,
      (client) => client.get(key),
    );
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as ActiveCallState;
        this.setMem(this.memSessions, callId, parsed);
        return parsed;
      } catch {
        return null;
      }
    }

    return this.getMem(this.memSessions, callId);
  }

  public async deleteSession(callId: string): Promise<void> {
    this.memSessions.delete(callId);
    const key = CALL_REDIS_KEYS.session(callId);
    await this.redisCommand?.withClient(`call:delSession:${key}`, (client) =>
      client.unlink(key),
    );
  }

  public async setUserBusy(userId: string, callId: string): Promise<void> {
    this.setMem(this.memUserBusy, userId, callId);
    const key = CALL_REDIS_KEYS.userBusy(userId);
    await this.redisCommand?.withClient(`call:setUserBusy:${key}`, (client) =>
      client.set(key, callId, 'EX', CALL_STATE_TTL_SECONDS),
    );
  }

  public async getUserBusyCallId(userId: string): Promise<string | null> {
    const key = CALL_REDIS_KEYS.userBusy(userId);
    const raw = await this.redisCommand?.withClient(
      `call:getUserBusy:${key}`,
      (client) => client.get(key),
    );
    if (raw !== undefined && raw !== null) {
      this.setMem(this.memUserBusy, userId, raw);
      return raw;
    }
    return this.getMem(this.memUserBusy, userId);
  }

  public async clearUserBusy(
    userId: string,
    expectedCallId?: string,
  ): Promise<void> {
    const currentMem = this.getMem(this.memUserBusy, userId);
    if (!expectedCallId || currentMem === expectedCallId) {
      this.memUserBusy.delete(userId);
    }

    const key = CALL_REDIS_KEYS.userBusy(userId);
    await this.redisCommand?.withClient(
      `call:clearUserBusy:${key}`,
      async (client) => {
        if (!expectedCallId) {
          await client.unlink(key);
          return;
        }
        const current = await client.get(key);
        if (current === expectedCallId) {
          await client.unlink(key);
        }
      },
    );
  }

  public async setConvActiveCall(
    conversationId: string,
    callId: string,
  ): Promise<void> {
    this.setMem(this.memConvActive, conversationId, callId);
    const key = CALL_REDIS_KEYS.convActive(conversationId);
    await this.redisCommand?.withClient(`call:setConvActive:${key}`, (client) =>
      client.set(key, callId, 'EX', CALL_STATE_TTL_SECONDS),
    );
  }

  public async getConvActiveCallId(
    conversationId: string,
  ): Promise<string | null> {
    const key = CALL_REDIS_KEYS.convActive(conversationId);
    const raw = await this.redisCommand?.withClient(
      `call:getConvActive:${key}`,
      (client) => client.get(key),
    );
    if (raw !== undefined && raw !== null) {
      this.setMem(this.memConvActive, conversationId, raw);
      return raw;
    }
    return this.getMem(this.memConvActive, conversationId);
  }

  public async clearConvActiveCall(
    conversationId: string,
    expectedCallId?: string,
  ): Promise<void> {
    const currentMem = this.getMem(this.memConvActive, conversationId);
    if (!expectedCallId || currentMem === expectedCallId) {
      this.memConvActive.delete(conversationId);
    }

    const key = CALL_REDIS_KEYS.convActive(conversationId);
    await this.redisCommand?.withClient(
      `call:clearConvActive:${key}`,
      async (client) => {
        if (!expectedCallId) {
          await client.unlink(key);
          return;
        }
        const current = await client.get(key);
        if (current === expectedCallId) {
          await client.unlink(key);
        }
      },
    );
  }

  private setMem<T>(
    store: Map<string, MemoryEntry<T>>,
    key: string,
    value: T,
  ): void {
    store.set(key, {
      value,
      expiresAt: Date.now() + CALL_STATE_TTL_SECONDS * 1000,
    });
  }

  private getMem<T>(store: Map<string, MemoryEntry<T>>, key: string): T | null {
    const entry = store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      store.delete(key);
      return null;
    }
    return entry.value;
  }
}

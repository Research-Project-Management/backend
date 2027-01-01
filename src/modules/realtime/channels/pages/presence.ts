import { Injectable, Logger, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import {
  PAGES_PRESENCE_COLORS,
  PAGES_REALTIME_DEFAULTS,
  PAGES_REDIS_KEYS,
  PagesRealtimeConfigService,
} from './config';
import type { CursorPosition, UserPresence } from './types';

export interface PublicPresence {
  userId: string;
  name: string;
  color?: string;
  avatar?: string;
  socketId: string;
}

export class PresenceMapper {
  private static readonly DEFAULT_COLOR = '#3b82f6';
  private static readonly COLOR_HEX_REGEX =
    /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

  public static sanitizeColor(color?: string | null): string {
    if (!color || typeof color !== 'string') {
      return PresenceMapper.DEFAULT_COLOR;
    }
    const trimmed = color.trim();
    return PresenceMapper.COLOR_HEX_REGEX.test(trimmed)
      ? trimmed
      : PresenceMapper.DEFAULT_COLOR;
  }

  public static sanitizeAvatar(avatar?: string | null): string | undefined {
    if (!avatar || typeof avatar !== 'string') {
      return undefined;
    }
    const trimmed = avatar.trim();
    if (trimmed.length === 0 || trimmed.length > 1000) {
      return undefined;
    }
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('data:image/')
    ) {
      return trimmed;
    }
    return undefined;
  }

  public static toPublicPresence(
    data: {
      userId?: string;
      name?: string;
      color?: string | null;
      avatar?: string | null;
    },
    socketId: string,
  ): PublicPresence {
    return {
      userId: data.userId || '',
      name: data.name?.trim() || 'Collaborator',
      color: PresenceMapper.sanitizeColor(data.color),
      avatar: PresenceMapper.sanitizeAvatar(data.avatar),
      socketId,
    };
  }

  public static toLeavePresence(
    userId: string,
    socketId: string,
  ): { userId: string; socketId: string } {
    return {
      userId,
      socketId,
    };
  }
}

const REDIS_MGET_CHUNK_SIZE = 500;

async function mgetChunked(
  client: { mget: (keys: string[]) => Promise<Array<string | null>> },
  keys: readonly string[],
): Promise<Array<string | null>> {
  if (keys.length === 0) return [];
  if (keys.length <= REDIS_MGET_CHUNK_SIZE) {
    return client.mget(keys as string[]);
  }
  const combined: Array<string | null> = [];
  for (let offset = 0; offset < keys.length; offset += REDIS_MGET_CHUNK_SIZE) {
    const chunk = keys.slice(offset, offset + REDIS_MGET_CHUNK_SIZE);
    const part = await client.mget(chunk);
    for (let j = 0; j < part.length; j++) {
      combined.push(part[j] ?? null);
    }
  }
  return combined;
}

@Injectable()
export class RoomPresenceStore {
  private readonly logger = new Logger(RoomPresenceStore.name);

  private readonly sessions = new Map<string, UserPresence>();
  private readonly spaceRooms = new Map<string, Set<string>>();
  private readonly docRooms = new Map<string, Set<string>>();
  private readonly lastCursorRedisSync = new Map<string, number>();

  constructor(
    @Optional() private readonly redis?: RedisCacheService,
    @Optional() private readonly config?: PagesRealtimeConfigService,
  ) {}

  private get sessionTtlSeconds(): number {
    return (
      this.config?.getPresenceConfig?.()?.sessionTtlSeconds ??
      PAGES_REALTIME_DEFAULTS.presence.sessionTtlSeconds
    );
  }

  private get cursorRedisThrottleMs(): number {
    return (
      this.config?.getPresenceConfig?.()?.cursorRedisThrottleMs ??
      PAGES_REALTIME_DEFAULTS.presence.cursorRedisThrottleMs
    );
  }

  private isRedisActive(): boolean {
    return !!(this.redis && this.redis.isReady() && this.redis.getClient());
  }

  private docKey(spaceId: string, docId: string): string {
    return `${spaceId}:${docId}`;
  }

  public getDeterministicColor(userId: string): string {
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
      hash = (hash << 5) - hash + userId.charCodeAt(i);
      hash |= 0;
    }
    const index = Math.abs(hash) % PAGES_PRESENCE_COLORS.length;
    return PAGES_PRESENCE_COLORS[index];
  }

  public getSession(socketId: string): UserPresence | null {
    return this.sessions.get(socketId) ?? null;
  }

  public async addProjectSession(session: UserPresence): Promise<void> {
    if (!session.color) {
      session.color = this.getDeterministicColor(session.userId);
    }
    this.sessions.set(session.socketId, session);

    let room = this.spaceRooms.get(session.spaceId);
    if (!room) {
      room = new Set();
      this.spaceRooms.set(session.spaceId, room);
    }
    room.add(session.socketId);

    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const roomKey = PAGES_REDIS_KEYS.projectRoom(session.spaceId);
        await Promise.all([
          client.set(
            PAGES_REDIS_KEYS.presence(session.socketId),
            JSON.stringify(session),
            'EX',
            this.sessionTtlSeconds,
          ),
          client.sadd(roomKey, session.socketId),
          client.expire(roomKey, this.sessionTtlSeconds * 2),
        ]);
      } catch (err) {
        this.logger.warn(`Redis addProjectSession error: ${String(err)}`);
      }
    }
  }

  public async removeProjectSession(
    spaceId: string,
    socketId: string,
  ): Promise<UserPresence | null> {
    const session = this.sessions.get(socketId);
    let activeDocId = session?.activeDocId;

    this.sessions.delete(socketId);
    this.lastCursorRedisSync.delete(socketId);

    const spaceRoom = this.spaceRooms.get(spaceId);
    if (spaceRoom) {
      spaceRoom.delete(socketId);
      if (spaceRoom.size === 0) {
        this.spaceRooms.delete(spaceId);
      }
    }

    if (activeDocId) {
      await this.leaveDocRoom(spaceId, activeDocId, socketId);
    }

    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const sessionKey = PAGES_REDIS_KEYS.presence(socketId);
        const projectKey = PAGES_REDIS_KEYS.projectRoom(spaceId);

        if (!activeDocId) {
          const raw = await client.get(sessionKey);
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as UserPresence;
              activeDocId = parsed.activeDocId;
            } catch {
              // Ignore parse error
            }
          }
        }

        const tasks: Promise<unknown>[] = [
          client.del(sessionKey),
          client.srem(projectKey, socketId),
        ];
        if (activeDocId) {
          tasks.push(
            client.srem(
              PAGES_REDIS_KEYS.docRoom(spaceId, activeDocId),
              socketId,
            ),
          );
        }
        await Promise.all(tasks);
      } catch (err) {
        this.logger.warn(`Redis removeProjectSession error: ${String(err)}`);
      }
    }

    return session ?? null;
  }

  public async getSpaceSessions(spaceId: string): Promise<UserPresence[]> {
    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const projectKey = PAGES_REDIS_KEYS.projectRoom(spaceId);
        const socketIds = await client.smembers(projectKey);

        if (!socketIds || socketIds.length === 0) {
          return [];
        }

        const keys = socketIds.map((sId: string) =>
          PAGES_REDIS_KEYS.presence(sId),
        );
        const rawSessions = await mgetChunked(client, keys);

        const results: UserPresence[] = [];
        const staleSockets: string[] = [];

        for (let i = 0; i < socketIds.length; i++) {
          const raw = rawSessions[i];
          const socketId = socketIds[i];

          if (raw) {
            try {
              results.push(JSON.parse(raw) as UserPresence);
            } catch (_err: unknown) {
              // Malformed presence JSON in Redis; queue socket ID for stale cleanup
              staleSockets.push(socketId);
            }
          } else {
            staleSockets.push(socketId);
          }
        }

        if (staleSockets.length > 0) {
          for (
            let offset = 0;
            offset < staleSockets.length;
            offset += REDIS_MGET_CHUNK_SIZE
          ) {
            await client
              .srem(
                projectKey,
                staleSockets.slice(offset, offset + REDIS_MGET_CHUNK_SIZE),
              )
              .catch((err: unknown) => {
                this.logger.warn(
                  `Redis srem stale project sockets error: ${String(err)}`,
                );
              });
          }
        }

        return results;
      } catch (err) {
        this.logger.warn(`Redis getSpaceSessions error: ${String(err)}`);
      }
    }

    const socketIds = this.spaceRooms.get(spaceId);
    if (!socketIds) return [];

    const result: UserPresence[] = [];
    for (const sId of socketIds) {
      const s = this.sessions.get(sId);
      if (s) result.push(s);
    }
    return result;
  }

  public async joinDocRoom(
    spaceId: string,
    docId: string,
    socketId: string,
  ): Promise<UserPresence[]> {
    const session = this.sessions.get(socketId);
    if (!session) return [];

    if (session.activeDocId && session.activeDocId !== docId) {
      await this.leaveDocRoom(spaceId, session.activeDocId, socketId);
    }

    session.activeDocId = docId;

    const key = this.docKey(spaceId, docId);
    let docRoom = this.docRooms.get(key);
    if (!docRoom) {
      docRoom = new Set();
      this.docRooms.set(key, docRoom);
    }
    docRoom.add(socketId);

    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const docRoomKey = PAGES_REDIS_KEYS.docRoom(spaceId, docId);
        await Promise.all([
          client.sadd(docRoomKey, socketId),
          client.expire(docRoomKey, this.sessionTtlSeconds * 2),
          client.set(
            PAGES_REDIS_KEYS.presence(socketId),
            JSON.stringify(session),
            'EX',
            this.sessionTtlSeconds,
          ),
        ]);
      } catch (err) {
        this.logger.warn(`Redis joinDocRoom error: ${String(err)}`);
      }
    }

    return this.getDocSessions(spaceId, docId);
  }

  public async leaveDocRoom(
    spaceId: string,
    docId: string,
    socketId: string,
  ): Promise<void> {
    this.lastCursorRedisSync.delete(socketId);
    const session = this.sessions.get(socketId);
    if (session && session.activeDocId === docId) {
      session.activeDocId = null;
      session.cursor = null;
    }

    const key = this.docKey(spaceId, docId);
    const docRoom = this.docRooms.get(key);
    if (docRoom) {
      docRoom.delete(socketId);
      if (docRoom.size === 0) {
        this.docRooms.delete(key);
      }
    }

    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const tasks: Promise<unknown>[] = [
          client.srem(PAGES_REDIS_KEYS.docRoom(spaceId, docId), socketId),
        ];
        if (session) {
          tasks.push(
            client.set(
              PAGES_REDIS_KEYS.presence(socketId),
              JSON.stringify(session),
              'EX',
              this.sessionTtlSeconds,
            ),
          );
        }
        await Promise.all(tasks);
      } catch (err) {
        this.logger.warn(`Redis leaveDocRoom error: ${String(err)}`);
      }
    }
  }

  public async getDocSessions(
    spaceId: string,
    docId: string,
  ): Promise<UserPresence[]> {
    if (this.isRedisActive()) {
      try {
        const client = this.redis!.getClient()!;
        const docKey = PAGES_REDIS_KEYS.docRoom(spaceId, docId);
        const socketIds = await client.smembers(docKey);

        if (!socketIds || socketIds.length === 0) {
          return [];
        }

        const keys = socketIds.map((sId: string) =>
          PAGES_REDIS_KEYS.presence(sId),
        );
        const rawSessions = await mgetChunked(client, keys);

        const results: UserPresence[] = [];
        const staleSockets: string[] = [];

        for (let i = 0; i < socketIds.length; i++) {
          const raw = rawSessions[i];
          const socketId = socketIds[i];

          if (raw) {
            try {
              results.push(JSON.parse(raw) as UserPresence);
            } catch (_err: unknown) {
              // Malformed presence JSON in Redis; queue socket ID for stale cleanup
              staleSockets.push(socketId);
            }
          } else {
            staleSockets.push(socketId);
          }
        }

        if (staleSockets.length > 0) {
          for (
            let offset = 0;
            offset < staleSockets.length;
            offset += REDIS_MGET_CHUNK_SIZE
          ) {
            await client
              .srem(
                docKey,
                staleSockets.slice(offset, offset + REDIS_MGET_CHUNK_SIZE),
              )
              .catch((err: unknown) => {
                this.logger.warn(
                  `Redis srem stale doc sockets error: ${String(err)}`,
                );
              });
          }
        }

        return results;
      } catch (err) {
        this.logger.warn(`Redis getDocSessions error: ${String(err)}`);
      }
    }

    const key = this.docKey(spaceId, docId);
    const socketIds = this.docRooms.get(key);
    if (!socketIds) return [];

    const result: UserPresence[] = [];
    for (const sId of socketIds) {
      const s = this.sessions.get(sId);
      if (s) result.push(s);
    }
    return result;
  }

  public async updateSessionCursor(
    spaceId: string,
    docId: string,
    socketId: string,
    cursor: CursorPosition,
  ): Promise<UserPresence | null> {
    const session = this.sessions.get(socketId);
    if (!session) return null;

    session.cursor = {
      row: Math.max(0, Math.floor(cursor.row)),
      column: Math.max(0, Math.floor(cursor.column)),
      selection: cursor.selection
        ? {
            anchor: {
              row: Math.max(0, Math.floor(cursor.selection.anchor.row)),
              column: Math.max(0, Math.floor(cursor.selection.anchor.column)),
            },
            head: {
              row: Math.max(0, Math.floor(cursor.selection.head.row)),
              column: Math.max(0, Math.floor(cursor.selection.head.column)),
            },
          }
        : undefined,
    };
    const now = Date.now();
    session.lastHeartbeat = now;

    if (this.isRedisActive()) {
      const lastSync = this.lastCursorRedisSync.get(socketId) ?? 0;
      if (now - lastSync >= this.cursorRedisThrottleMs) {
        this.lastCursorRedisSync.set(socketId, now);
        try {
          const client = this.redis!.getClient()!;
          await client.set(
            PAGES_REDIS_KEYS.presence(socketId),
            JSON.stringify(session),
            'EX',
            this.sessionTtlSeconds,
          );
        } catch (err) {
          this.logger.warn(`Redis updateSessionCursor error: ${String(err)}`);
        }
      }
    }

    return session;
  }
}

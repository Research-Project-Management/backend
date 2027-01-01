/**
 * modules/pages/docstore/services/presence.service.ts
 * O(U_page) page-indexed HTTP presence + O(1) LRU cache + WebSocket presence merging.
 */

import {
  Inject,
  Injectable,
  Logger,
  Optional,
  BadRequestException,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  LivePresenceUser,
  NOOP_LIVE_COLLABORATION,
} from '@/modules/pages/core';

export interface ActivePresenceUser {
  id: string;
  userId?: string;
  name: string;
  color: string;
  lastSeen: number;
  fileId: string | null;
  spaceId?: string | null;
  cursor?: Record<string, unknown> | null;
  lastHeartbeat?: number;
  transport?: string;
}

export interface HeartbeatBody {
  name?: string;
  color?: string;
  cursor?: Record<string, unknown> | null;
  userId?: string;
  [key: string]: unknown;
}

const COLOR_HEX_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function sanitizePresenceColor(color?: string | null): string {
  if (!color || typeof color !== 'string') return '#2563EB';
  const trimmed = color.trim();
  return COLOR_HEX_REGEX.test(trimmed) ? trimmed : '#2563EB';
}

function sanitizeCursorPayload(
  cursor?: Record<string, unknown> | null,
): Record<string, unknown> | null | undefined {
  if (!cursor || typeof cursor !== 'object') return cursor;
  const out: Record<string, unknown> = {};
  for (const key of ['line', 'column', 'ch', 'head', 'anchor', 'from', 'to']) {
    const val = cursor[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = Math.max(0, Math.min(1_000_000, Math.floor(val)));
    }
  }
  return out;
}

@Injectable()
export class PresenceService implements OnModuleDestroy {
  private readonly logger = new Logger(PresenceService.name);
  private static readonly HTTP_PRESENCE_TTL_MS = 60_000;
  private static readonly MAX_HTTP_PRESENCE_ENTRIES = 5000;
  private static readonly MAX_CACHE_ENTRIES = 2000;
  private static readonly SPACE_ID_CACHE_TTL_MS = 300_000;
  private static readonly PRESENCE_CACHE_TTL_MS = 1_000;

  private readonly httpPresence = new Map<string, ActivePresenceUser>();
  private readonly httpKeysByPage = new Map<string, Set<string>>();
  private readonly spaceIdCache = new Map<
    string,
    { spaceId: string | null; expiresAt: number }
  >();
  private readonly presenceCache = new Map<
    string,
    {
      expiresAt: number;
      promise: Promise<{
        users: Array<LivePresenceUser | ActivePresenceUser>;
        realtimeAvailable: boolean;
      }>;
    }
  >();
  private liveCollab: LiveCollaborationPort | null | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
  ) {
    this.liveCollab =
      liveCollab && liveCollab !== NOOP_LIVE_COLLABORATION ? liveCollab : null;
  }

  public onModuleDestroy(): void {
    this.presenceCache.clear();
    this.httpPresence.clear();
    this.httpKeysByPage.clear();
    this.spaceIdCache.clear();
    this.liveCollab = undefined;
  }

  private deleteHttpPresenceKey(key: string): void {
    const existing = this.httpPresence.get(key);
    this.httpPresence.delete(key);
    if (existing?.fileId) {
      const pageSet = this.httpKeysByPage.get(existing.fileId);
      if (pageSet) {
        pageSet.delete(key);
        if (pageSet.size === 0) {
          this.httpKeysByPage.delete(existing.fileId);
        }
      }
    }
  }

  private upsertHttpPresence(key: string, user: ActivePresenceUser): void {
    if (this.httpPresence.has(key)) {
      this.deleteHttpPresenceKey(key);
    } else {
      while (
        this.httpPresence.size >= PresenceService.MAX_HTTP_PRESENCE_ENTRIES
      ) {
        const oldestKey = this.httpPresence.keys().next().value;
        if (oldestKey === undefined) break;
        this.deleteHttpPresenceKey(oldestKey);
      }
    }

    this.httpPresence.set(key, user);
    if (user.fileId) {
      let pageSet = this.httpKeysByPage.get(user.fileId);
      if (!pageSet) {
        pageSet = new Set<string>();
        this.httpKeysByPage.set(user.fileId, pageSet);
      }
      pageSet.add(key);
    }
  }

  private invalidatePresenceCache(
    pageId: string,
    authorizedSpaceId?: string,
  ): void {
    this.presenceCache.delete(pageId);
    if (authorizedSpaceId) {
      this.presenceCache.delete(`${authorizedSpaceId}:${pageId}`);
    }
  }

  private async resolveSpaceId(id: string): Promise<string | null> {
    if (!isUuid(id)) return null;

    const now = Date.now();
    const cached = this.spaceIdCache.get(id);
    if (cached) {
      if (cached.expiresAt > now) {
        this.spaceIdCache.delete(id);
        this.spaceIdCache.set(id, cached);
        return cached.spaceId;
      }
      this.spaceIdCache.delete(id);
    }

    let resolved: string | null = null;
    if (this.prisma.page?.findUnique) {
      const page = await Promise.resolve(
        this.prisma.page.findUnique({
          where: { id },
          select: { spaceId: true, deletedAt: true },
        }),
      ).catch(() => null);
      if (page && !page.deletedAt && page.spaceId) {
        resolved = page.spaceId;
      }
    }
    if (!resolved) {
      const doc = await this.prisma.pageDoc.findUnique({
        where: { id },
        select: { spaceId: true },
      });
      resolved =
        doc?.spaceId ?? (doc as { spaceId?: string } | null)?.spaceId ?? null;
    }
    if (!resolved) {
      const node = await this.prisma.pageNode.findFirst({
        where: { OR: [{ id }, { pageId: id }, { spaceId: id }] },
        select: { spaceId: true },
      });
      resolved =
        node?.spaceId ?? (node as { spaceId?: string } | null)?.spaceId ?? null;
    }

    while (this.spaceIdCache.size >= PresenceService.MAX_CACHE_ENTRIES) {
      const oldestKey = this.spaceIdCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.spaceIdCache.delete(oldestKey);
    }
    this.spaceIdCache.set(id, {
      spaceId: resolved,
      expiresAt: Date.now() + PresenceService.SPACE_ID_CACHE_TTL_MS,
    });

    return resolved;
  }

  private async verifyPageInSpace(
    pageId: string,
    authorizedSpaceId?: string,
  ): Promise<string | null> {
    if (!authorizedSpaceId) {
      return this.resolveSpaceId(pageId);
    }
    if (pageId === authorizedSpaceId) {
      return authorizedSpaceId;
    }
    const resolved = await this.resolveSpaceId(pageId);
    if (!resolved || resolved !== authorizedSpaceId) {
      throw new NotFoundException(`Document ${pageId} not found in space`);
    }
    return resolved;
  }

  public async collectPresence(
    pageId: string,
    authorizedSpaceId?: string,
  ): Promise<{
    users: Array<LivePresenceUser | ActivePresenceUser>;
    realtimeAvailable: boolean;
  }> {
    if (authorizedSpaceId) {
      await this.verifyPageInSpace(pageId, authorizedSpaceId);
    }
    const cacheKey = authorizedSpaceId
      ? `${authorizedSpaceId}:${pageId}`
      : pageId;
    const now = Date.now();
    const cached = this.presenceCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > now) {
        return cached.promise;
      }
      this.presenceCache.delete(cacheKey);
    }

    const promise = this.fetchPresence(pageId, authorizedSpaceId).catch(
      (err: unknown) => {
        this.presenceCache.delete(cacheKey);
        throw err;
      },
    );

    while (this.presenceCache.size >= PresenceService.MAX_CACHE_ENTRIES) {
      const oldestKey = this.presenceCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.presenceCache.delete(oldestKey);
    }

    this.presenceCache.set(cacheKey, {
      expiresAt: now + PresenceService.PRESENCE_CACHE_TTL_MS,
      promise,
    });
    return promise;
  }

  private async fetchPresence(
    pageId: string,
    authorizedSpaceId?: string,
  ): Promise<{
    users: Array<LivePresenceUser | ActivePresenceUser>;
    realtimeAvailable: boolean;
  }> {
    const now = Date.now();
    const byUser = new Map<string, LivePresenceUser | ActivePresenceUser>();
    const pageKeys = this.httpKeysByPage.get(pageId);

    if (pageKeys) {
      for (const key of [...pageKeys]) {
        const user = this.httpPresence.get(key);
        if (!user) {
          pageKeys.delete(key);
          continue;
        }
        if (now - user.lastSeen > PresenceService.HTTP_PRESENCE_TTL_MS) {
          this.deleteHttpPresenceKey(key);
        } else if (
          !authorizedSpaceId ||
          !user.spaceId ||
          user.spaceId === authorizedSpaceId
        ) {
          byUser.set(user.id, {
            ...user,
            userId: user.id,
            lastHeartbeat: user.lastSeen,
            transport: 'http',
          });
        }
      }
      if (pageKeys.size === 0) {
        this.httpKeysByPage.delete(pageId);
      }
    }

    const live = this.liveCollab ?? null;
    if (live) {
      const spaceId = authorizedSpaceId ?? (await this.resolveSpaceId(pageId));
      if (spaceId) {
        try {
          for (const u of await live.getPresence(spaceId, pageId)) {
            byUser.set(u.userId, {
              ...u,
              lastHeartbeat: u.lastSeen,
              transport: 'websocket',
            });
          }
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Live presence lookup failed: ${message}`);
        }
      }
    }
    return { users: [...byUser.values()], realtimeAvailable: !!live };
  }

  public async recordHeartbeat(
    pageId: string,
    userId: string | undefined,
    userName: string,
    body?: HeartbeatBody,
    authorizedSpaceId?: string,
  ): Promise<{ success: true }> {
    if (!userId) {
      throw new BadRequestException('Authenticated user required');
    }
    if (authorizedSpaceId) {
      await this.verifyPageInSpace(pageId, authorizedSpaceId);
    }

    const presenceKey = authorizedSpaceId
      ? `${authorizedSpaceId}:${pageId}:${userId}`
      : `${pageId}:${userId}`;
    this.upsertHttpPresence(presenceKey, {
      id: userId,
      name: String(userName || 'Collaborator').slice(0, 120),
      color: sanitizePresenceColor(body?.color),
      fileId: pageId,
      spaceId: authorizedSpaceId ?? null,
      cursor: sanitizeCursorPayload(body?.cursor),
      lastSeen: Date.now(),
    });
    this.invalidatePresenceCache(pageId, authorizedSpaceId);
    return { success: true };
  }

  public async leaveRoom(
    pageId: string,
    userId?: string,
    authorizedSpaceId?: string,
  ): Promise<{ success: true }> {
    if (authorizedSpaceId) {
      await this.verifyPageInSpace(pageId, authorizedSpaceId);
    }
    if (userId) {
      this.deleteHttpPresenceKey(`${pageId}:${userId}`);
      if (authorizedSpaceId) {
        this.deleteHttpPresenceKey(`${authorizedSpaceId}:${pageId}:${userId}`);
      }
    }
    this.invalidatePresenceCache(pageId, authorizedSpaceId);
    return { success: true };
  }
}

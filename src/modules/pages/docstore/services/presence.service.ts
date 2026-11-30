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
  projectId?: string | null;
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
  private static readonly PROJECT_ID_CACHE_TTL_MS = 300_000;
  private static readonly PRESENCE_CACHE_TTL_MS = 1_000;

  private readonly httpPresence = new Map<string, ActivePresenceUser>();
  private readonly httpKeysByPage = new Map<string, Set<string>>();
  private readonly projectIdCache = new Map<
    string,
    { projectId: string | null; expiresAt: number }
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
    this.projectIdCache.clear();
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
      while (this.httpPresence.size >= PresenceService.MAX_HTTP_PRESENCE_ENTRIES) {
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
    authorizedProjectId?: string,
  ): void {
    this.presenceCache.delete(pageId);
    if (authorizedProjectId) {
      this.presenceCache.delete(`${authorizedProjectId}:${pageId}`);
    }
  }

  private async resolveProjectId(id: string): Promise<string | null> {
    if (!isUuid(id)) return null;

    const now = Date.now();
    const cached = this.projectIdCache.get(id);
    if (cached) {
      if (cached.expiresAt > now) {
        this.projectIdCache.delete(id);
        this.projectIdCache.set(id, cached);
        return cached.projectId;
      }
      this.projectIdCache.delete(id);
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
        doc?.spaceId ??
        (doc as { projectId?: string } | null)?.projectId ??
        null;
    }
    if (!resolved) {
      const node = await this.prisma.pageNode.findFirst({
        where: { OR: [{ id }, { pageId: id }, { spaceId: id }] },
        select: { spaceId: true },
      });
      resolved =
        node?.spaceId ??
        (node as { projectId?: string } | null)?.projectId ??
        null;
    }

    while (this.projectIdCache.size >= PresenceService.MAX_CACHE_ENTRIES) {
      const oldestKey = this.projectIdCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.projectIdCache.delete(oldestKey);
    }
    this.projectIdCache.set(id, {
      projectId: resolved,
      expiresAt: Date.now() + PresenceService.PROJECT_ID_CACHE_TTL_MS,
    });

    return resolved;
  }

  private async verifyPageInProject(
    pageId: string,
    authorizedProjectId?: string,
  ): Promise<string | null> {
    if (!authorizedProjectId) {
      return this.resolveProjectId(pageId);
    }
    if (pageId === authorizedProjectId) {
      return authorizedProjectId;
    }
    const resolved = await this.resolveProjectId(pageId);
    if (!resolved || resolved !== authorizedProjectId) {
      throw new NotFoundException(`Document ${pageId} not found in project`);
    }
    return resolved;
  }

  public async collectPresence(
    pageId: string,
    authorizedProjectId?: string,
  ): Promise<{
    users: Array<LivePresenceUser | ActivePresenceUser>;
    realtimeAvailable: boolean;
  }> {
    if (authorizedProjectId) {
      await this.verifyPageInProject(pageId, authorizedProjectId);
    }
    const cacheKey = authorizedProjectId
      ? `${authorizedProjectId}:${pageId}`
      : pageId;
    const now = Date.now();
    const cached = this.presenceCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > now) {
        return cached.promise;
      }
      this.presenceCache.delete(cacheKey);
    }

    const promise = this.fetchPresence(pageId, authorizedProjectId).catch(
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
    authorizedProjectId?: string,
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
          !authorizedProjectId ||
          !user.projectId ||
          user.projectId === authorizedProjectId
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
      const projectId =
        authorizedProjectId ?? (await this.resolveProjectId(pageId));
      if (projectId) {
        try {
          for (const u of await live.getPresence(projectId, pageId)) {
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
    authorizedProjectId?: string,
  ): Promise<{ success: true }> {
    if (!userId) {
      throw new BadRequestException('Authenticated user required');
    }
    if (authorizedProjectId) {
      await this.verifyPageInProject(pageId, authorizedProjectId);
    }

    const presenceKey = authorizedProjectId
      ? `${authorizedProjectId}:${pageId}:${userId}`
      : `${pageId}:${userId}`;
    this.upsertHttpPresence(presenceKey, {
      id: userId,
      name: String(userName || 'Collaborator').slice(0, 120),
      color: sanitizePresenceColor(body?.color),
      fileId: pageId,
      projectId: authorizedProjectId ?? null,
      cursor: sanitizeCursorPayload(body?.cursor),
      lastSeen: Date.now(),
    });
    this.invalidatePresenceCache(pageId, authorizedProjectId);
    return { success: true };
  }

  public async leaveRoom(
    pageId: string,
    userId?: string,
    authorizedProjectId?: string,
  ): Promise<{ success: true }> {
    if (authorizedProjectId) {
      await this.verifyPageInProject(pageId, authorizedProjectId);
    }
    if (userId) {
      this.deleteHttpPresenceKey(`${pageId}:${userId}`);
      if (authorizedProjectId) {
        this.deleteHttpPresenceKey(`${authorizedProjectId}:${pageId}:${userId}`);
      }
    }
    this.invalidatePresenceCache(pageId, authorizedProjectId);
    return { success: true };
  }
}

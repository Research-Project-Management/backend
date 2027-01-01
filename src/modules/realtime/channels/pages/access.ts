import { Injectable, Logger, Optional } from '@nestjs/common';
import { AuthzService, Role, Permission } from '@/modules/identity/authz';
import { DocstoreService } from '@/modules/pages/docstore/docstore.service';
import { PrismaService, isUuid } from '@/core';
import { RealtimeServiceUnavailableException } from '../../core/errors';
import {
  PAGES_REALTIME_DEFAULTS,
  PagesRealtimeConfigService,
  resolvePersonalSpaceId,
} from './config';
import type { WsAccessLevel } from './types';

export type RealtimeAccessDecision = 'allowed' | 'denied' | 'unavailable';

export interface RealtimeProjectAccess {
  canRead: boolean;
  canWrite: boolean;
  isAdmin?: boolean;
  role: Role | 'none';
  decision: RealtimeAccessDecision;
}

interface CachedAccessEntry {
  spaceId: string;
  access: RealtimeProjectAccess;
  expiresAt: number;
}

@Injectable()
export class RealtimeAccessService {
  private readonly logger = new Logger(RealtimeAccessService.name);
  private readonly cache = new Map<string, CachedAccessEntry>();
  private readonly keysBySpace = new Map<string, Set<string>>();

  constructor(
    private readonly accessService: AuthzService,
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: PagesRealtimeConfigService,
    @Optional() private readonly docstoreService?: DocstoreService,
  ) {}

  private deleteCacheKey(key: string): void {
    const existing = this.cache.get(key);
    this.cache.delete(key);
    if (existing) {
      const set = this.keysBySpace.get(existing.spaceId);
      if (set) {
        set.delete(key);
        if (set.size === 0) {
          this.keysBySpace.delete(existing.spaceId);
        }
      }
    }
  }

  private setCacheEntry(
    spaceId: string,
    key: string,
    access: RealtimeProjectAccess,
    now: number,
  ): void {
    const accessCfg = this.config?.getAccessConfig?.();
    const maxEntries =
      accessCfg?.maxCacheEntries ??
      PAGES_REALTIME_DEFAULTS.access.maxCacheEntries;
    const ttlSeconds =
      accessCfg?.cacheTtlSeconds ??
      PAGES_REALTIME_DEFAULTS.access.cacheTtlSeconds;

    if (this.cache.has(key)) {
      this.deleteCacheKey(key);
    } else if (maxEntries > 0) {
      while (this.cache.size >= maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey === undefined) break;
        this.deleteCacheKey(oldestKey);
      }
    }

    this.cache.set(key, {
      spaceId,
      access,
      expiresAt: now + ttlSeconds * 1000,
    });
    let set = this.keysBySpace.get(spaceId);
    if (!set) {
      set = new Set<string>();
      this.keysBySpace.set(spaceId, set);
    }
    set.add(key);
  }

  private getCacheKey(spaceId: string, userId: string): string {
    return `${spaceId}:${userId}`;
  }

  public evictCache(spaceId: string, userId?: string): void {
    if (userId) {
      this.deleteCacheKey(this.getCacheKey(spaceId, userId));
      return;
    }
    const spaceKeys = this.keysBySpace.get(spaceId);
    if (!spaceKeys) return;
    for (const key of spaceKeys) {
      this.cache.delete(key);
    }
    this.keysBySpace.delete(spaceId);
  }

  public async getProjectAccess(
    spaceId: string,
    userId: string,
  ): Promise<RealtimeProjectAccess> {
    spaceId = resolvePersonalSpaceId(spaceId, userId);

    if (!spaceId || !userId || !isUuid(spaceId) || !isUuid(userId)) {
      return {
        canRead: false,
        canWrite: false,
        role: 'none',
        decision: 'denied',
      };
    }

    const cacheKey = this.getCacheKey(spaceId, userId);
    const cached = this.cache.get(cacheKey);
    const now = Date.now();

    if (cached) {
      if (cached.expiresAt > now) {
        this.cache.delete(cacheKey);
        this.cache.set(cacheKey, cached);
        return cached.access;
      }
      this.deleteCacheKey(cacheKey);
    }

    if (spaceId.toLowerCase() === userId.toLowerCase()) {
      const ownerResult: RealtimeProjectAccess = {
        canRead: true,
        canWrite: true,
        isAdmin: true,
        role: Role.OWNER,
        decision: 'allowed',
      };
      this.setCacheEntry(spaceId, cacheKey, ownerResult, now);
      return ownerResult;
    }

    try {
      let context = await this.accessService.getMemberAccessContext(
        spaceId,
        userId,
      );

      if (!context) {
        const [space, page, pageDoc] = await Promise.all([
          this.prisma.space?.findUnique
            ? Promise.resolve(
                this.prisma.space.findUnique({
                  where: { id: spaceId },
                  select: { type: true, ownerUserId: true, projectId: true },
                }),
              ).catch(() => null)
            : Promise.resolve(null),
          this.prisma.page?.findUnique
            ? Promise.resolve(
                this.prisma.page.findUnique({
                  where: { id: spaceId },
                  select: {
                    spaceId: true,
                    createdById: true,
                    deletedAt: true,
                  },
                }),
              ).catch(() => null)
            : Promise.resolve(null),
          this.prisma.pageDoc?.findUnique
            ? Promise.resolve(
                this.prisma.pageDoc.findUnique({
                  where: { id: spaceId },
                  select: { spaceId: true, deletedAt: true },
                }),
              ).catch(() => null)
            : Promise.resolve(null),
        ]);

        const grantOwner = (): RealtimeProjectAccess => {
          const ownerAccess: RealtimeProjectAccess = {
            canRead: true,
            canWrite: true,
            isAdmin: true,
            role: Role.OWNER,
            decision: 'allowed',
          };
          this.setCacheEntry(spaceId, cacheKey, ownerAccess, now);
          return ownerAccess;
        };

        if (space?.ownerUserId === userId) {
          return grantOwner();
        }
        if (
          space?.projectId &&
          isUuid(space.projectId) &&
          space.projectId !== spaceId
        ) {
          context = await this.accessService.getMemberAccessContext(
            space.projectId,
            userId,
          );
        }

        if (!context && page && !page.deletedAt) {
          if (page.spaceId === userId || page.createdById === userId) {
            return grantOwner();
          }
          if (
            page.spaceId &&
            isUuid(page.spaceId) &&
            page.spaceId !== spaceId
          ) {
            context = await this.accessService.getMemberAccessContext(
              page.spaceId,
              userId,
            );
            if (!context && this.prisma.space?.findUnique) {
              const pageSpace = await Promise.resolve(
                this.prisma.space.findUnique({
                  where: { id: page.spaceId },
                  select: { ownerUserId: true },
                }),
              ).catch(() => null);
              if (pageSpace?.ownerUserId === userId) {
                return grantOwner();
              }
            }
          }
        }

        if (!context && pageDoc && !pageDoc.deletedAt) {
          if (pageDoc.spaceId === userId) {
            return grantOwner();
          }
          if (
            pageDoc.spaceId &&
            isUuid(pageDoc.spaceId) &&
            pageDoc.spaceId !== spaceId
          ) {
            const parentAccess = await this.getProjectAccess(
              pageDoc.spaceId,
              userId,
            );
            this.setCacheEntry(spaceId, cacheKey, parentAccess, now);
            return parentAccess;
          }
        }
      }

      if (!context) {
        const deniedResult: RealtimeProjectAccess = {
          canRead: false,
          canWrite: false,
          role: 'none',
          decision: 'denied',
        };
        this.setCacheEntry(spaceId, cacheKey, deniedResult, now);
        return deniedResult;
      }

      const canRead = context.effectivePermissions.includes(
        Permission.DOCUMENT_READ,
      );

      const canWrite = context.effectivePermissions.includes(
        Permission.DOCUMENT_UPDATE,
      );

      const accessResult: RealtimeProjectAccess = {
        canRead,
        canWrite,
        isAdmin: context.role === Role.OWNER,
        role: context.role,
        decision: 'allowed',
      };

      this.setCacheEntry(spaceId, cacheKey, accessResult, now);
      return accessResult;
    } catch (err: unknown) {
      this.logger.error(
        `Failed to resolve member access context for user ${userId} in project ${spaceId}: ${(err as Error)?.message}`,
      );
      return {
        canRead: false,
        canWrite: false,
        role: 'none',
        decision: 'unavailable',
      };
    }
  }

  public async resolveCanonicalSpaceAndPage(
    rawId: string,
    userId: string,
  ): Promise<{ spaceId: string; pageId?: string }> {
    if (!rawId || typeof rawId !== 'string') {
      return { spaceId: rawId };
    }
    const trimmed = resolvePersonalSpaceId(rawId.trim(), userId);
    if (!isUuid(trimmed)) {
      return { spaceId: trimmed };
    }
    if (userId && trimmed.toLowerCase() === userId.toLowerCase()) {
      return { spaceId: userId };
    }

    try {
      const page = this.prisma?.page?.findUnique
        ? await Promise.resolve(
            this.prisma.page.findUnique({
              where: { id: trimmed },
              select: { id: true, spaceId: true, deletedAt: true },
            }),
          ).catch(() => null)
        : null;
      if (page?.spaceId) {
        return { spaceId: page.spaceId, pageId: page.id };
      }

      const pageDoc = this.prisma?.pageDoc?.findUnique
        ? await Promise.resolve(
            this.prisma.pageDoc.findUnique({
              where: { id: trimmed },
              select: { id: true, spaceId: true, pageId: true },
            }),
          ).catch(() => null)
        : null;
      if (pageDoc?.spaceId) {
        return {
          spaceId: pageDoc.spaceId,
          pageId: pageDoc.pageId ?? undefined,
        };
      }
    } catch {
      // Fall back to raw trimmed UUID if lookup fails transiently
    }

    return { spaceId: trimmed };
  }

  public async checkAccess(
    spaceId: string,
    userId: string,
    requiredLevel: WsAccessLevel,
  ): Promise<RealtimeAccessDecision> {
    if (requiredLevel === 'none') {
      return 'allowed';
    }

    const access = await this.getProjectAccess(spaceId, userId);

    if (access.decision === 'unavailable') {
      return 'unavailable';
    }

    if (access.decision === 'denied' || access.role === 'none') {
      return 'denied';
    }

    if (requiredLevel === 'member') {
      return 'allowed';
    }

    if (requiredLevel === 'read') {
      return access.canRead ? 'allowed' : 'denied';
    }

    if (requiredLevel === 'write') {
      return access.canWrite ? 'allowed' : 'denied';
    }

    return 'denied';
  }

  public async validateDocInSpace(
    spaceId: string,
    docId: string,
    expectedPageId?: string,
  ): Promise<boolean> {
    if (!spaceId || !docId || !isUuid(spaceId) || !isUuid(docId)) {
      return false;
    }

    try {
      if (this.docstoreService) {
        const doc = await this.docstoreService.getDocById(docId);
        if (doc) {
          if (doc.deleted) {
            return false;
          }
          if (doc.spaceId === spaceId) {
            if (expectedPageId && doc.pageId && doc.pageId !== expectedPageId) {
              return false;
            }
            return true;
          }
          if (
            doc.spaceId &&
            isUuid(doc.spaceId) &&
            this.prisma.page?.findUnique
          ) {
            const page = await Promise.resolve(
              this.prisma.page.findUnique({
                where: { id: doc.spaceId },
                select: { id: true, spaceId: true, deletedAt: true },
              }),
            ).catch(() => null);
            if (
              page &&
              !page.deletedAt &&
              (page.id === spaceId || page.spaceId === spaceId) &&
              (!expectedPageId || page.id === expectedPageId)
            ) {
              return true;
            }
          }
          if (!this.prisma?.pageDoc?.findUnique) {
            return false;
          }
        } else if (!this.prisma?.pageDoc?.findUnique) {
          return false;
        }
      }

      if (!this.prisma?.pageDoc?.findUnique) {
        return false;
      }

      const doc = await this.prisma.pageDoc.findUnique({
        where: { id: docId },
        select: { spaceId: true, pageId: true, deletedAt: true },
      });

      if (!doc || doc.deletedAt) {
        return false;
      }

      if (doc.spaceId === spaceId) {
        if (expectedPageId && doc.pageId && doc.pageId !== expectedPageId) {
          return false;
        }
        return true;
      }

      if (doc.pageId === spaceId) {
        return !expectedPageId || doc.pageId === expectedPageId;
      }

      const candidatePageId = doc.pageId || doc.spaceId;
      if (
        candidatePageId &&
        isUuid(candidatePageId) &&
        this.prisma.page?.findUnique
      ) {
        const page = await Promise.resolve(
          this.prisma.page.findUnique({
            where: { id: candidatePageId },
            select: { id: true, spaceId: true, deletedAt: true },
          }),
        ).catch(() => null);
        if (
          page &&
          !page.deletedAt &&
          (page.id === spaceId || page.spaceId === spaceId) &&
          (!expectedPageId || page.id === expectedPageId)
        ) {
          return true;
        }
      }

      return false;
    } catch (err: unknown) {
      this.logger.error(
        `Database outage while verifying doc ownership for doc ${docId} in space ${spaceId}: ${(err as Error)?.message}`,
      );
      throw new RealtimeServiceUnavailableException(
        'Service temporarily unavailable: database error verifying document ownership',
      );
    }
  }
}

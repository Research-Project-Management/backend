import { Injectable, Logger, Optional } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import {
  normalizeSpaceId,
  libraryConfig,
  invalidateLibraryScopeCaches,
} from '@/modules/library/core';

/**
 * ItemCacheCoordinator
 * Encapsulates Redis caching and invalidation logic across Item scopes, details, and fulltext entries.
 */
@Injectable()
export class ItemCacheCoordinator {
  private readonly logger = new Logger(ItemCacheCoordinator.name);
  private readonly isTestEnv = libraryConfig().app.isTest;

  constructor(@Optional() private readonly cache?: RedisCacheService) {}

  async invalidateItemCache(
    id: string,
    userId?: string,
    spaceId?: string,
    options?: {
      skipScopeInvalidation?: boolean;
      onlyUserStateOverlay?: boolean;
      preserveContentCaches?: boolean;
    },
  ): Promise<void> {
    if (!this.cache) return;
    try {
      await invalidateLibraryScopeCaches(this.cache, {
        userId,
        spaceId,
        itemIds: [id],
        skipScopeInvalidation:
          options?.skipScopeInvalidation === true || !userId,
        onlyUserStateOverlay: options?.onlyUserStateOverlay,
        preserveContentCaches: options?.preserveContentCaches,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to invalidate cache for item ${id}: ${message}`);
    }
  }

  async invalidateScopeListCache(
    userId: string,
    spaceId?: string,
  ): Promise<void> {
    if (!this.cache) return;
    try {
      await invalidateLibraryScopeCaches(this.cache, { userId, spaceId });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to invalidate scope caches: ${message}`);
    }
  }

  async invalidateBulkItemsCache(
    itemIds: string[],
    userId: string,
    spaceId?: string,
    additionalSpaceIds?: Array<string | null | undefined>,
    options?: {
      skipScopeInvalidation?: boolean;
      onlyUserStateOverlay?: boolean;
      preserveContentCaches?: boolean;
    },
  ): Promise<void> {
    if (itemIds.length === 0 || !this.cache) return;
    try {
      await invalidateLibraryScopeCaches(this.cache, {
        userId,
        spaceId,
        itemIds,
        additionalSpaceIds,
        skipScopeInvalidation: options?.skipScopeInvalidation,
        onlyUserStateOverlay: options?.onlyUserStateOverlay,
        preserveContentCaches: options?.preserveContentCaches,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to invalidate bulk item caches (${itemIds.length} items): ${message}`,
      );
    }
  }

  async invalidateForWrite(params: {
    userId: string;
    spaceId?: string | null;
    itemIds?: string[];
    additionalSpaceIds?: Array<string | null | undefined>;
    skipScopeInvalidation?: boolean;
    onlyUserStateOverlay?: boolean;
    preserveContentCaches?: boolean;
  }): Promise<void> {
    const validSpaceId = normalizeSpaceId(params.spaceId ?? undefined);
    if (params.itemIds && params.itemIds.length > 0) {
      await this.invalidateBulkItemsCache(
        params.itemIds,
        params.userId,
        validSpaceId,
        params.additionalSpaceIds,
        {
          skipScopeInvalidation: params.skipScopeInvalidation,
          onlyUserStateOverlay: params.onlyUserStateOverlay,
          preserveContentCaches: params.preserveContentCaches,
        },
      );
      return;
    }
    if (!params.skipScopeInvalidation) {
      await this.invalidateScopeListCache(params.userId, validSpaceId);
    }
  }
}

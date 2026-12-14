import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { RedisCacheService, shouldRunWorkerConsumers } from '@/core';
import {
  LIBRARY_REDIS_KEYS,
  CircuitBreaker,
  ResilienceRegistryService,
  SsrfGuardService,
} from '@/modules/library/core';
import {
  FeedRetrievalService,
  redactFeedUrl,
} from '@/modules/library/ingestion/services/feed-retrieval.service';
import {
  FeedsRepository,
  type FeedSubscriptionRecord,
} from '@/modules/library/ingestion/repositories/feeds.repository';
import { libraryConfig } from '@/modules/library/core/config/library.config';
import {
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

type FeedSubscriptionDto = FeedSubscriptionRecord;

export function canonicalizeFeedUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    throw new BadRequestException('A valid HTTP/HTTPS URL is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    throw new BadRequestException('A valid HTTP/HTTPS URL is required');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException('A valid HTTP/HTTPS URL is required');
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException(
      'Feed URLs containing user credentials are not allowed',
    );
  }
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }
  parsed.hash = '';
  return parsed.toString();
}

@Injectable()
export class FeedsService {
  private readonly logger = new Logger(FeedsService.name);
  private readonly feedFetcher: {
    fetchAcademicFeed: FeedRetrievalService['fetchAcademicFeed'];
  };

  constructor(
    private readonly feedsRepo: FeedsRepository,
    urlCaptureOrFeedRetrieval: FeedRetrievalService,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() feedRetrievalService?: FeedRetrievalService,
    @Optional() private readonly ssrfGuard?: SsrfGuardService,
  ) {
    this.feedFetcher = feedRetrievalService ?? urlCaptureOrFeedRetrieval;
  }

  private async createFeedOrFindExisting(data: {
    url: string;
    title: string;
    siteUrl?: string | null;
    description?: string | null;
  }) {
    try {
      return await this.feedsRepo.createFeed(data);
    } catch (err: unknown) {
      const prismaCode =
        err && typeof err === 'object' && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (prismaCode === 'P2002') {
        const existing = await this.feedsRepo.findFeedByUrl(data.url);
        if (existing) return existing;
      }
      throw err;
    }
  }

  private async invalidateSubscriptionsCache(spaceId: string): Promise<void> {
    if (!this.cache) return;
    await this.cache
      .del(LIBRARY_REDIS_KEYS.feedSubscriptions(spaceId))
      .catch(() => undefined);
  }

  async getSubscriptions(spaceId: string): Promise<FeedSubscriptionDto[]> {
    if (typeof this.feedsRepo.findSubscriptionsBySpace === 'function') {
      return this.feedsRepo.findSubscriptionsBySpace(spaceId);
    }
    return this.feedsRepo.findSubscriptionsByUser(spaceId);
  }

  async subscribe(
    spaceId: string,
    urlOrUserId: string,
    urlOrCustomTitle?: string,
    customTitleOrCleanupDays?: string | number,
    cleanupDaysOrReadAfter?: number,
    cleanupReadAfterOrUnreadAfter?: number,
    cleanupUnreadAfterArg?: number,
  ): Promise<FeedSubscriptionDto> {
    // Support both explicit `(spaceId, userId, url, customTitle?, cleanupDays?, cleanupReadAfter?, cleanupUnreadAfter?)`
    // and legacy 1-tenant `(userId, url, customTitle?, cleanupDays?, cleanupReadAfter?, cleanupUnreadAfter?)`.
    const isTwoIdCall =
      typeof urlOrCustomTitle === 'string' &&
      /^https?:\/\//i.test(urlOrCustomTitle.trim()) &&
      !/^https?:\/\//i.test(urlOrUserId.trim());

    const effectiveSpaceId = spaceId;
    const effectiveUserId = isTwoIdCall ? urlOrUserId : spaceId;
    const rawUrl = isTwoIdCall ? (urlOrCustomTitle ?? '') : urlOrUserId;
    const customTitle = isTwoIdCall
      ? typeof customTitleOrCleanupDays === 'string'
        ? customTitleOrCleanupDays
        : undefined
      : urlOrCustomTitle;
    const cleanupDays = isTwoIdCall
      ? cleanupDaysOrReadAfter
      : typeof customTitleOrCleanupDays === 'number'
        ? customTitleOrCleanupDays
        : undefined;
    const cleanupReadAfter = isTwoIdCall
      ? cleanupReadAfterOrUnreadAfter
      : cleanupDaysOrReadAfter;
    const cleanupUnreadAfter = isTwoIdCall
      ? cleanupUnreadAfterArg
      : cleanupReadAfterOrUnreadAfter;

    const cleanUrl = canonicalizeFeedUrl(rawUrl);

    if (this.ssrfGuard) {
      await this.ssrfGuard.assertSafeUrl(cleanUrl);
    }

    let feed = await this.feedsRepo.findFeedByUrl(cleanUrl);

    if (!feed) {
      const resolvedCustomTitle = customTitle?.trim();
      if (resolvedCustomTitle && resolvedCustomTitle !== cleanUrl) {
        // Fast-path: Client-Side Protocol Virtualizer already resolved the feed title
        feed = await this.createFeedOrFindExisting({
          url: cleanUrl,
          title: resolvedCustomTitle,
          siteUrl: null,
          description: null,
        });
      } else {
        try {
          const fetched = await this.feedFetcher.fetchAcademicFeed(cleanUrl);
          feed = await this.feedsRepo.findFeedByUrl(cleanUrl);
          if (!feed) {
            feed = await this.createFeedOrFindExisting({
              url: cleanUrl,
              title: fetched.feedTitle || cleanUrl,
              siteUrl: fetched.siteUrl || fetched.feedUrl || null,
              description: fetched.description || null,
            });
          }
        } catch (err: unknown) {
          if (
            err instanceof ForbiddenException ||
            err instanceof BadRequestException
          ) {
            throw err;
          }
          this.logger.warn(
            `Could not parse feed at ${redactFeedUrl(cleanUrl)} during subscribe: ${err instanceof Error ? err.message : String(err)}`,
          );
          feed = await this.createFeedOrFindExisting({
            url: cleanUrl,
            title: cleanUrl,
            siteUrl: null,
          });
        }
      }
    }

    const subscription = await this.feedsRepo.upsertSubscription({
      spaceId: effectiveSpaceId,
      userId: effectiveUserId,
      feedId: feed.id,
      customTitle,
      cleanupDays,
      cleanupReadAfter,
      cleanupUnreadAfter,
    });
    await this.invalidateSubscriptionsCache(effectiveSpaceId);
    return subscription;
  }

  async unsubscribe(spaceId: string, feedId: string): Promise<void> {
    await this.feedsRepo.deleteSubscription(spaceId, feedId);
    await this.invalidateSubscriptionsCache(spaceId);
  }

  async updateSubscription(
    spaceId: string,
    feedId: string,
    data: {
      customTitle?: string;
      cleanupDays?: number;
      cleanupReadAfter?: number;
      cleanupUnreadAfter?: number;
      url?: string;
    },
  ): Promise<FeedSubscriptionDto> {
    const existing = await this.feedsRepo.findSubscription(spaceId, feedId);
    if (!existing) {
      throw new NotFoundException('Subscription not found');
    }

    let targetFeedId: string | undefined = undefined;
    if (data.url && data.url.trim()) {
      const cleanUrl = canonicalizeFeedUrl(data.url);
      if (cleanUrl !== existing.feed.url) {
        if (this.ssrfGuard) {
          await this.ssrfGuard.assertSafeUrl(cleanUrl);
        }
        let feed = await this.feedsRepo.findFeedByUrl(cleanUrl);
        if (!feed) {
          try {
            const fetched = await this.feedFetcher.fetchAcademicFeed(
              cleanUrl,
              true,
            );
            feed = await this.feedsRepo.findFeedByUrl(cleanUrl);
            if (!feed) {
              feed = await this.createFeedOrFindExisting({
                url: cleanUrl,
                title: fetched.feedTitle || cleanUrl,
                siteUrl: fetched.siteUrl || fetched.feedUrl || null,
                description: fetched.description || null,
              });
            }
          } catch (err: unknown) {
            if (
              err instanceof ForbiddenException ||
              err instanceof BadRequestException
            ) {
              throw err;
            }
            feed = await this.createFeedOrFindExisting({
              url: cleanUrl,
              title: cleanUrl,
              siteUrl: null,
            });
          }
        }
        targetFeedId = feed.id;
      }
    }

    const updated = await this.feedsRepo.updateSubscriptionById(existing.id, {
      customTitle: data.customTitle,
      cleanupDays: data.cleanupDays,
      cleanupReadAfter: data.cleanupReadAfter,
      cleanupUnreadAfter: data.cleanupUnreadAfter,
      feedId: targetFeedId,
    });
    await this.invalidateSubscriptionsCache(spaceId);
    return updated;
  }

  async getFeedItems(
    spaceId: string,
    userIdOrFeedId: string,
    feedIdOrOptions?:
      | string
      | {
          readStatus?: 'read' | 'unread' | 'all';
          limit?: number;
          cursor?: string;
          page?: number;
          search?: string;
          forceRefresh?: boolean;
        },
    maybeOptions?: {
      readStatus?: 'read' | 'unread' | 'all';
      limit?: number;
      cursor?: string;
      page?: number;
      search?: string;
      forceRefresh?: boolean;
    },
  ) {
    const isExplicitSpaceCall = typeof feedIdOrOptions === 'string';
    const effectiveSpaceId = spaceId;
    const effectiveUserId = isExplicitSpaceCall ? userIdOrFeedId : spaceId;
    const feedId = isExplicitSpaceCall ? feedIdOrOptions : userIdOrFeedId;
    const options = isExplicitSpaceCall ? maybeOptions : feedIdOrOptions;

    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const readStatus = options?.readStatus ?? 'all';
    const subscription = await this.feedsRepo.findSubscription(
      effectiveSpaceId,
      feedId,
    );
    if (!subscription) {
      throw new NotFoundException('Feed subscription not found');
    }
    const resolvedFeedId = subscription.feedId || feedId;

    if (options?.forceRefresh && subscription.feed?.url) {
      try {
        await this.feedFetcher.fetchAcademicFeed(subscription.feed.url, true);
      } catch (err: unknown) {
        this.logger.warn(
          `[FeedsService] Force refresh failed for feed "${redactFeedUrl(subscription.feed.url)}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const items = await this.feedsRepo.findFeedItemsForUser({
      userId: effectiveUserId,
      feedId: resolvedFeedId,
      readStatus,
      limit: limit + 1,
      pageSize: limit,
      cursor: options?.cursor,
      page: options?.page,
      search: options?.search,
      cleanupReadAfter: subscription.cleanupReadAfter,
      cleanupUnreadAfter: subscription.cleanupUnreadAfter,
    });

    const queryLower = options?.search?.trim().toLowerCase() || '';
    const filteredItems = queryLower
      ? items.filter((it) => {
          const titleMatch = (it.title || '')
            .toLowerCase()
            .includes(queryLower);
          const abstractMatch = (it.abstract || '')
            .toLowerCase()
            .includes(queryLower);
          const doiMatch = (it.doi || '').toLowerCase().includes(queryLower);
          const arxivMatch = (it.arxivId || '')
            .toLowerCase()
            .includes(queryLower);
          const categoryMatch = (it.primaryCategory || '')
            .toLowerCase()
            .includes(queryLower);
          const authorsMatch = Array.isArray(it.authors)
            ? it.authors.some((a: unknown) => {
                if (typeof a === 'string') {
                  return a.toLowerCase().includes(queryLower);
                }
                if (isRecord(a)) {
                  return [
                    getStringField(a, 'name'),
                    getStringField(a, 'fullName'),
                    getStringField(a, 'firstName'),
                    getStringField(a, 'lastName'),
                  ].some((part) =>
                    (part || '').toLowerCase().includes(queryLower),
                  );
                }
                return false;
              })
            : false;
          return (
            titleMatch ||
            abstractMatch ||
            doiMatch ||
            arxivMatch ||
            categoryMatch ||
            authorsMatch
          );
        })
      : items;

    const hasNextPage = filteredItems.length > limit;
    const pagedItems = hasNextPage
      ? filteredItems.slice(0, limit)
      : filteredItems;
    const nextCursor = hasNextPage
      ? (pagedItems[pagedItems.length - 1]?.id ?? null)
      : null;

    type MappedFeedItem = {
      id: string;
      feedId: string;
      guid: string;
      title: string;
      url: string | null;
      pdfUrl: string | null;
      doi: string | null;
      arxivId: string | null;
      primaryCategory: string | null;
      authors: unknown;
      abstract: string | null;
      license: string | null;
      comments: string | null;
      metadata: unknown;
      publishedAt: Date;
      isRead: boolean;
      readAt: Date | null;
      savedItemId: string | null;
      isSaved: boolean;
    };

    const mapped: MappedFeedItem[] & {
      paginationMeta?: {
        hasNextPage: boolean;
        nextCursor: string | null;
        limit: number;
      };
    } = pagedItems.map((it) => {
      const state = it.readStates?.[0];
      const rawMeta = Reflect.get(it, 'metadata');
      const rawIsRead = Reflect.get(it, 'isRead');
      const rawReadAt = Reflect.get(it, 'readAt');
      const rawSavedItemId = Reflect.get(it, 'savedItemId');
      const rawIsSaved = Reflect.get(it, 'isSaved');
      return {
        id: it.id,
        feedId: it.feedId,
        guid: it.guid,
        title: it.title,
        url: it.url,
        pdfUrl: it.pdfUrl,
        doi: it.doi,
        arxivId: it.arxivId,
        primaryCategory: it.primaryCategory,
        authors: it.authors,
        abstract: it.abstract,
        license: it.license,
        comments: it.comments,
        metadata: rawMeta,
        publishedAt: it.publishedAt,
        isRead:
          typeof rawIsRead === 'boolean'
            ? rawIsRead
            : state?.isRead !== undefined
              ? state.isRead
              : Boolean(state?.readAt),
        readAt: rawReadAt instanceof Date ? rawReadAt : (state?.readAt ?? null),
        savedItemId:
          typeof rawSavedItemId === 'string'
            ? rawSavedItemId
            : (state?.savedItemId ?? null),
        isSaved:
          typeof rawIsSaved === 'boolean'
            ? rawIsSaved
            : Boolean(state?.savedItemId),
      };
    });

    Object.defineProperty(mapped, 'paginationMeta', {
      value: { hasNextPage, nextCursor, limit },
      enumerable: false,
    });

    return mapped;
  }

  async markFeedAllRead(
    spaceId: string,
    userIdOrFeedId: string,
    maybeFeedId?: string,
  ): Promise<{ markedCount: number }> {
    const effectiveSpaceId = spaceId;
    const effectiveUserId = maybeFeedId ? userIdOrFeedId : spaceId;
    const feedId = maybeFeedId ?? userIdOrFeedId;

    const subscription = await this.feedsRepo.findSubscription(
      effectiveSpaceId,
      feedId,
    );
    if (!subscription) {
      throw new NotFoundException('Feed subscription not found');
    }
    const resolvedFeedId = subscription.feedId || feedId;
    const batchSize = 500;
    const maxBatches = 20;
    let totalMarked = 0;

    for (let batch = 0; batch < maxBatches; batch++) {
      const unreadItems = await this.feedsRepo.findFeedItemsForUser({
        userId: effectiveUserId,
        feedId: resolvedFeedId,
        readStatus: 'unread',
        limit: batchSize,
      });
      const ids = unreadItems.map((it) => it.id).filter(Boolean);
      if (ids.length === 0) break;
      await this.feedsRepo.markManyItemsRead(effectiveUserId, ids);
      totalMarked += ids.length;
      if (ids.length < batchSize) break;
    }

    return { markedCount: totalMarked };
  }

  async exportOpml(spaceId: string): Promise<string> {
    const subs = await this.getSubscriptions(spaceId);
    const escapeXml = (str: string) =>
      (str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    const outlines = subs
      .map((s) => {
        const title = escapeXml(
          s.customTitle || s.feed?.title || s.feed?.url || 'Academic Feed',
        );
        const xmlUrl = escapeXml(s.feed?.url || '');
        const htmlUrl = s.feed?.siteUrl
          ? ` htmlUrl="${escapeXml(s.feed.siteUrl)}"`
          : '';
        return xmlUrl
          ? `      <outline type="rss" text="${title}" title="${title}" xmlUrl="${xmlUrl}"${htmlUrl}/>`
          : '';
      })
      .filter(Boolean)
      .join('\n');

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<opml version="2.0">',
      '  <head>',
      '    <title>Flux Academic Feeds</title>',
      `    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
      '  </head>',
      '  <body>',
      '    <outline text="Academic Feeds" title="Academic Feeds">',
      outlines,
      '    </outline>',
      '  </body>',
      '</opml>',
    ].join('\n');
  }

  async importOpml(
    spaceId: string,
    userIdOrOpmlXml: string,
    maybeOpmlXml?: string,
  ): Promise<{
    importedCount: number;
    totalParsed: number;
    subscriptions: FeedSubscriptionDto[];
  }> {
    const effectiveSpaceId = spaceId;
    const effectiveUserId =
      maybeOpmlXml !== undefined ? userIdOrOpmlXml : spaceId;
    const opmlXml = maybeOpmlXml !== undefined ? maybeOpmlXml : userIdOrOpmlXml;

    if (!opmlXml || typeof opmlXml !== 'string') {
      throw new BadRequestException('OPML XML content is required');
    }
    if (opmlXml.length > 1024 * 1024) {
      throw new BadRequestException('OPML XML content exceeds the 1MB limit');
    }
    if (/<!(?:doctype|entity)\b/i.test(opmlXml)) {
      throw new BadRequestException(
        'OPML XML must not contain DOCTYPE or ENTITY declarations',
      );
    }
    const outlineRegex = /<outline\b([^>]*?)\/?>/gi;
    const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    const decodeXml = (val: string) =>
      val
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');

    const candidates: Array<{ url: string; title?: string }> = [];
    const seenUrls = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = outlineRegex.exec(opmlXml)) !== null) {
      const attrsRaw = match[1] || '';
      const attrs: Record<string, string> = {};
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRegex.exec(attrsRaw)) !== null) {
        const k = attrMatch[1].toLowerCase();
        if (k === '__proto__' || k === 'constructor' || k === 'prototype')
          continue;
        const v = decodeXml(attrMatch[2] ?? attrMatch[3] ?? '').trim();
        attrs[k] = v;
      }
      const xmlUrl = attrs.xmlurl || attrs.url;
      if (xmlUrl && /^https?:\/\//i.test(xmlUrl)) {
        let canonical: string | null = null;
        try {
          canonical = canonicalizeFeedUrl(xmlUrl);
        } catch (_err) {
          // Ignore malformed or credential-bearing URLs in OPML entries
        }
        if (canonical && !seenUrls.has(canonical)) {
          seenUrls.add(canonical);
          candidates.push({
            url: canonical,
            title: attrs.title || attrs.text || undefined,
          });
        }
      }
    }

    const subscriptions: FeedSubscriptionDto[] = [];
    for (const candidate of candidates.slice(0, 50)) {
      try {
        const subscription = await this.subscribe(
          effectiveSpaceId,
          effectiveUserId,
          candidate.url,
          candidate.title,
        );
        subscriptions.push(subscription);
      } catch (err: unknown) {
        this.logger.warn(
          `[FeedsService] Skipping OPML feed "${redactFeedUrl(candidate.url)}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return {
      importedCount: subscriptions.length,
      totalParsed: candidates.length,
      subscriptions,
    };
  }

  async markItemRead(
    spaceId: string,
    userIdOrItemId: string,
    itemIdOrIsRead?: string | boolean,
    maybeIsRead?: boolean,
  ): Promise<void> {
    const isExplicitSpaceCall = typeof itemIdOrIsRead === 'string';
    const effectiveSpaceId = spaceId;
    const effectiveUserId = isExplicitSpaceCall ? userIdOrItemId : spaceId;
    const itemId = isExplicitSpaceCall ? itemIdOrIsRead : userIdOrItemId;
    const isRead = isExplicitSpaceCall
      ? (maybeIsRead ?? true)
      : typeof itemIdOrIsRead === 'boolean'
        ? itemIdOrIsRead
        : true;

    const canonicalId = await this.feedsRepo.resolveFeedItemUuid(
      itemId,
      effectiveSpaceId,
    );
    if (!canonicalId) {
      throw new NotFoundException(
        `Feed item "${itemId}" not found in space subscriptions`,
      );
    }

    await this.feedsRepo.setItemReadState(effectiveUserId, canonicalId, isRead);
  }

  async markAllRead(
    spaceId: string,
    userIdOrItemIds: string | string[],
    maybeItemIds?: string[],
  ): Promise<void> {
    const isExplicitSpaceCall = typeof userIdOrItemIds === 'string';
    const effectiveSpaceId = spaceId;
    const effectiveUserId = isExplicitSpaceCall ? userIdOrItemIds : spaceId;
    const itemIds = isExplicitSpaceCall
      ? (maybeItemIds ?? [])
      : userIdOrItemIds;

    if (!itemIds || itemIds.length === 0) return;

    const resolvedIds = await this.feedsRepo.resolveFeedItemUuids(
      itemIds.slice(0, 200),
      effectiveSpaceId,
    );

    if (resolvedIds.length === 0) return;

    await this.feedsRepo.markManyItemsRead(effectiveUserId, resolvedIds);
  }
}

/**
 * FeedsEngine
 * Implements the Full 5 Resilience & Scalability Patterns:
 * 1. Bulkhead Pattern: Bounded concurrency pool (max 3 concurrent external feeds) to prevent network socket exhaustion
 * 2. Circuit Breaker Pattern: Automatically disables dead/failing feeds to protect workers from hanging
 * 3. Random Jitter: Desynchronizes polling schedules to eliminate Thundering Herd spikes
 * 4. Fallback Pattern: Fallback to Postgres articles or Crossref Search when blocked
 * 5. ETag / 304 Conditional Polling: Zero unnecessary bandwidth consumption
 * 6. Automated Retention Pruning: Zero database bloat over years of operation
 */
@Injectable()
export class FeedsEngine implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeedsEngine.name);
  private pollingTimer: NodeJS.Timeout | null = null;
  private pruningTimer: NodeJS.Timeout | null = null;
  private readonly pendingTimeouts = new Set<NodeJS.Timeout>();
  private isShuttingDown = false;
  private isPollingActive = false;

  private readonly BULKHEAD_MAX_CONCURRENCY = 3;
  private readonly FAILURE_THRESHOLD = 3;
  private readonly RESET_TIMEOUT_MS = 12 * 60 * 60 * 1000;
  private static readonly SCHEDULER_LOCK_KEY = 'flux:feeds:scheduler-lock';
  private static readonly POLL_LOCK_TTL_SECONDS = 900;
  private static readonly PRUNE_LOCK_TTL_SECONDS = 900;
  private static readonly RELEASE_LOCK_LUA =
    'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
  private readonly feedFetcher: {
    fetchAcademicFeed: FeedRetrievalService['fetchAcademicFeed'];
  };

  constructor(
    urlCaptureOrFeedRetrieval: FeedRetrievalService,
    @Optional() private readonly feedsRepo?: FeedsRepository,
    @Optional()
    private readonly resilienceRegistry: ResilienceRegistryService = new ResilienceRegistryService(),
    @Optional() feedRetrievalService?: FeedRetrievalService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {
    this.feedFetcher = feedRetrievalService ?? urlCaptureOrFeedRetrieval;
  }

  private async withSchedulerLock<T>(
    ttlSeconds: number,
    fn: () => Promise<T>,
  ): Promise<{ acquired: boolean; result?: T }> {
    const client = this.cache?.isReady?.() ? this.cache.getClient?.() : null;
    if (!client || typeof client.set !== 'function') {
      // Safely degrade in unit tests or Redis-disabled single-process runs
      return { acquired: true, result: await fn() };
    }

    const token = randomUUID();
    let acquiredRedisLock = false;
    try {
      const setRes = await client.set(
        FeedsEngine.SCHEDULER_LOCK_KEY,
        token,
        'EX',
        ttlSeconds,
        'NX',
      );
      if (setRes !== 'OK') {
        return { acquired: false };
      }
      acquiredRedisLock = true;
    } catch (err: unknown) {
      this.logger.warn(
        `Feeds scheduler lock acquisition failed, degrading to local execution: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { acquired: true, result: await fn() };
    }

    try {
      return { acquired: true, result: await fn() };
    } finally {
      if (acquiredRedisLock) {
        try {
          if (typeof client.eval === 'function') {
            await client.eval(
              FeedsEngine.RELEASE_LOCK_LUA,
              1,
              FeedsEngine.SCHEDULER_LOCK_KEY,
              token,
            );
          } else if (typeof client.del === 'function') {
            await client.del(FeedsEngine.SCHEDULER_LOCK_KEY);
          }
        } catch (err: unknown) {
          this.logger.warn(
            `Feeds scheduler lock release warning: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  private scheduleTimeout(fn: () => void, delayMs: number): NodeJS.Timeout {
    const handle = setTimeout(
      () => {
        this.pendingTimeouts.delete(handle);
        if (!this.isShuttingDown) {
          fn();
        }
      },
      Math.max(0, delayMs),
    );
    handle.unref?.();
    this.pendingTimeouts.add(handle);
    return handle;
  }

  onModuleInit(): void {
    this.isShuttingDown = false;
    if (libraryConfig().app.isTest || !shouldRunWorkerConsumers()) return;

    const initialJitterMs = Math.floor(20 * 1000 + Math.random() * 20 * 1000);
    this.scheduleTimeout(() => {
      this.pollAllFeeds().catch((err) => {
        this.logger.warn(
          `Initial feed polling cycle error: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, initialJitterMs);

    const basePollIntervalMs = 2 * 60 * 60 * 1000;
    this.pollingTimer = setInterval(() => {
      if (this.isShuttingDown) return;
      const jitter = Math.floor(Math.random() * 0.2 * basePollIntervalMs);
      this.scheduleTimeout(() => {
        this.pollAllFeeds().catch((err) => {
          this.logger.warn(
            `Scheduled feed polling error: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }, jitter);
    }, basePollIntervalMs);
    this.pollingTimer.unref?.();

    const pruneIntervalMs = 24 * 60 * 60 * 1000;
    this.scheduleTimeout(
      () => {
        this.pruneOldFeedArticles().catch((err) => {
          this.logger.warn(
            `Initial feed pruning error: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      },
      2 * 60 * 1000,
    );

    this.pruningTimer = setInterval(() => {
      if (this.isShuttingDown) return;
      this.pruneOldFeedArticles().catch((err) => {
        this.logger.warn(
          `Daily feed retention pruning error: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, pruneIntervalMs);
    this.pruningTimer.unref?.();

    this.logger.log(
      'FeedsEngine initialized with Bulkhead (concurrency: 3), Circuit Breaker, Random Jitter (2h) and Retention Pruning (24h).',
    );
  }

  onModuleDestroy(): void {
    this.isShuttingDown = true;
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
    if (this.pruningTimer) {
      clearInterval(this.pruningTimer);
      this.pruningTimer = null;
    }
    for (const handle of this.pendingTimeouts) {
      clearTimeout(handle);
    }
    this.pendingTimeouts.clear();
  }

  public get circuitBreakers(): Map<string, CircuitBreaker> {
    return this.resilienceRegistry.getBreakersByPrefix('feed:');
  }

  private getBreaker(feedUrl: string): CircuitBreaker {
    return this.resilienceRegistry.getCircuitBreaker(`feed:${feedUrl}`, {
      failureThreshold: this.FAILURE_THRESHOLD,
      resetTimeoutMs: this.RESET_TIMEOUT_MS,
    });
  }

  canExecute(feedUrl: string): boolean {
    return this.getBreaker(feedUrl).canExecute();
  }

  recordSuccess(feedUrl: string): void {
    this.getBreaker(feedUrl).recordSuccess();
  }

  recordFailure(feedUrl: string, reason: string): void {
    const breaker = this.getBreaker(feedUrl);
    const wasOpen = breaker.isOpen;
    breaker.recordFailure(true);
    if (!wasOpen && breaker.isOpen) {
      this.logger.warn(
        `🚨 Circuit Breaker TRIPPED for "${redactFeedUrl(feedUrl)}" (${breaker.getFailures()} consecutive failures: ${reason}). Silencing for 12 hours to protect worker threads.`,
      );
    }
  }

  async pollAllFeeds(): Promise<void> {
    if (
      !this.feedsRepo?.isAvailable ||
      this.isPollingActive ||
      this.isShuttingDown
    ) {
      return;
    }
    this.isPollingActive = true;

    try {
      await this.withSchedulerLock(
        FeedsEngine.POLL_LOCK_TTL_SECONDS,
        async () => {
          const activeFeeds =
            await this.feedsRepo!.findActiveFeedsForPolling(100);
          if (activeFeeds.length === 0 || this.isShuttingDown) return;

          this.logger.log(
            `Starting background feed refresh for ${activeFeeds.length} active feeds (Bulkhead limit: ${this.BULKHEAD_MAX_CONCURRENCY})...`,
          );

          for (
            let i = 0;
            i < activeFeeds.length;
            i += this.BULKHEAD_MAX_CONCURRENCY
          ) {
            if (this.isShuttingDown) break;
            const chunk = activeFeeds.slice(
              i,
              i + this.BULKHEAD_MAX_CONCURRENCY,
            );

            await Promise.all(
              chunk.map(async (feed) => {
                if (this.isShuttingDown) return;
                if (!this.canExecute(feed.url)) {
                  this.logger.debug(
                    `Skipping feed "${redactFeedUrl(feed.url)}" — Circuit Breaker is OPEN.`,
                  );
                  return;
                }

                try {
                  await this.feedFetcher.fetchAcademicFeed(
                    feed.url,
                    false,
                    undefined,
                    { bypassCooldown: true },
                  );
                  this.recordSuccess(feed.url);
                  await this.feedsRepo?.markFeedPollSuccess(feed.id);
                } catch (fetchErr: unknown) {
                  const errMsg =
                    fetchErr instanceof Error
                      ? fetchErr.message
                      : String(fetchErr);
                  this.logger.warn(
                    `Failed background fetch for feed "${redactFeedUrl(feed.url)}": ${errMsg}`,
                  );
                  this.recordFailure(feed.url, errMsg);
                  await this.feedsRepo?.markFeedPollFailure(feed.id);
                }
              }),
            );

            if (this.isShuttingDown) break;
            const jitterDelay = 3000 + Math.floor(Math.random() * 1000);
            await new Promise<void>((resolve) => {
              this.scheduleTimeout(resolve, jitterDelay);
            });
          }
        },
      );
    } finally {
      this.isPollingActive = false;
    }
  }

  async pruneOldFeedArticles(
    defaultRetentionDays = 60,
    systemHardCapDays = 180,
  ): Promise<number> {
    if (!this.feedsRepo?.isAvailable || this.isShuttingDown) return 0;

    try {
      const lockOutcome = await this.withSchedulerLock(
        FeedsEngine.PRUNE_LOCK_TTL_SECONDS,
        async () => {
          const feeds =
            await this.feedsRepo!.findFeedsWithRetentionPreferences();
          if (feeds.length === 0 || this.isShuttingDown) return 0;

          let totalPurged = 0;
          const now = Date.now();
          const hardCapDate = new Date(
            now - systemHardCapDays * 24 * 60 * 60 * 1000,
          );

          for (const feed of feeds) {
            if (this.isShuttingDown) break;
            let readRetentionDays = defaultRetentionDays;
            let unreadRetentionDays = defaultRetentionDays;

            if (feed.subscriptions.length > 0) {
              const readPrefs = feed.subscriptions.map(
                (s) => s.cleanupReadAfter ?? s.cleanupUnreadAfter,
              );
              const unreadPrefs = feed.subscriptions.map(
                (s) => s.cleanupUnreadAfter,
              );
              readRetentionDays = readPrefs.some((days) => days <= 0)
                ? systemHardCapDays
                : Math.min(Math.max(...readPrefs), systemHardCapDays);
              unreadRetentionDays = unreadPrefs.some((days) => days <= 0)
                ? systemHardCapDays
                : Math.min(Math.max(...unreadPrefs), systemHardCapDays);
            }

            const subscriberUserIds = feed.subscriptions
              .map(
                (s) =>
                  (
                    s as {
                      userId?: string;
                      createdById?: string;
                      spaceId?: string;
                    }
                  ).userId ??
                  (s as { createdById?: string }).createdById ??
                  (s as { spaceId?: string }).spaceId,
              )
              .filter(
                (uid): uid is string => typeof uid === 'string' && Boolean(uid),
              );

            const readCutoffDate = new Date(
              now - readRetentionDays * 24 * 60 * 60 * 1000,
            );
            const unreadCutoffDate = new Date(
              now - unreadRetentionDays * 24 * 60 * 60 * 1000,
            );
            const [purgedRead, purgedUnread, purgedHardCap] = await Promise.all(
              [
                this.feedsRepo!.deleteFeedItemsOlderThan(
                  readCutoffDate,
                  feed.id,
                  'read',
                  subscriberUserIds,
                ),
                this.feedsRepo!.deleteFeedItemsOlderThan(
                  unreadCutoffDate,
                  feed.id,
                  'unread',
                  subscriberUserIds,
                ),
                this.feedsRepo!.deleteFeedItemsOlderThan(hardCapDate, feed.id),
              ],
            );
            totalPurged += purgedRead + purgedUnread + purgedHardCap;
          }

          if (totalPurged > 0) {
            this.logger.log(
              `Feed Retention Pruner: Safely purged ${totalPurged} feed items based on subscriber preferences.`,
            );
          }
          return totalPurged;
        },
      );
      return lockOutcome.result ?? 0;
    } catch (err: unknown) {
      this.logger.warn(
        `Retention pruning failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }
  }
}

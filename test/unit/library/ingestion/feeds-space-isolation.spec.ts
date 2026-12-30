import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { SsrfGuardService } from '@/modules/library/core';
import { FeedsController } from '@/modules/library/ingestion/controllers/feeds.controller';
import { FeedsRepository } from '@/modules/library/ingestion/repositories/feeds.repository';
import {
  canonicalizeFeedUrl,
  FeedsEngine,
  FeedsService,
} from '@/modules/library/ingestion/services/feeds.service';
import type { RedisCacheService } from '@/core';

describe('Library Space-Scoped Feeds Isolation', () => {
  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const PROJECT_SPACE = '33333333-3333-4333-8333-333333333333';
  const FEED_ID = '44444444-4444-4444-8444-444444444444';
  const ITEM_ID = '55555555-5555-4555-8555-555555555555';

  describe('Space-Scoped Feeds Architecture (C-1, S-8, E-13)', () => {
    it('canonicalizes URLs, rejects credentials, enforces SSRF on subscribe & update, and isolates space subscriptions vs per-user read state', async () => {
      expect(
        canonicalizeFeedUrl('HTTPS://RSS.ArXiv.org:443/rss/cs.AI#section'),
      ).toBe('https://rss.arxiv.org/rss/cs.AI');
      expect(() =>
        canonicalizeFeedUrl('https://user:secret@example.com/feed.xml'),
      ).toThrow(BadRequestException);

      const upsertSubscription = jest.fn(async (params) => ({
        id: 'sub-1',
        spaceId: params.spaceId,
        createdById: params.userId,
        userId: params.userId,
        feedId: params.feedId,
        customTitle: params.customTitle ?? null,
        cleanupReadAfter: 7,
        cleanupUnreadAfter: 30,
        feed: {
          id: params.feedId,
          url: 'https://rss.arxiv.org/rss/cs.AI',
          title: 'Shared Feed Title',
          siteUrl: null,
          description: null,
          lastFetchedAt: null,
        },
      }));
      const resolveFeedItemUuid = jest.fn(
        async (itemId: string, spaceId?: string) =>
          spaceId === PROJECT_SPACE && itemId === ITEM_ID ? ITEM_ID : null,
      );
      const setItemReadState = jest.fn(async () => undefined);
      const assertSafeUrl = jest
        .fn()
        .mockResolvedValue(new URL('https://rss.arxiv.org/rss/cs.AI'));

      const feedsRepo = fromPartial<FeedsRepository>({
        findFeedByUrl: jest.fn(async () => ({
          id: FEED_ID,
          url: 'https://rss.arxiv.org/rss/cs.AI',
          title: 'Shared Feed Title',
          siteUrl: 'https://arxiv.org',
        })),
        findSubscription: jest.fn(async (spaceId: string) =>
          spaceId === PROJECT_SPACE
            ? {
                id: 'sub-1',
                spaceId: PROJECT_SPACE,
                createdById: USER_A,
                userId: USER_A,
                feedId: FEED_ID,
                customTitle: null,
                cleanupReadAfter: 7,
                cleanupUnreadAfter: 30,
                feed: {
                  id: FEED_ID,
                  url: 'https://rss.arxiv.org/rss/cs.AI',
                  title: 'Shared Feed Title',
                  siteUrl: 'https://arxiv.org',
                  description: null,
                  lastFetchedAt: null,
                },
              }
            : null,
        ),
        updateSubscriptionById: jest.fn(async (_id, data) =>
          fromPartial({ id: 'sub-1', customTitle: data.customTitle ?? null }),
        ),
        upsertSubscription,
        resolveFeedItemUuid,
        setItemReadState,
      });

      const cacheDel = jest.fn(async () => undefined);
      const feedsService = new FeedsService(
        feedsRepo,
        fromPartial({ fetchAcademicFeed: jest.fn() }),
        fromPartial({ del: cacheDel }),
        undefined,
        fromPartial<SsrfGuardService>({ assertSafeUrl }),
      );
      const feedsController = new FeedsController(feedsService);

      await feedsController.subscribe(
        USER_A,
        {
          url: 'HTTPS://rss.arxiv.org:443/rss/cs.AI#frag',
          customTitle: 'Team Custom Feed Name',
        },
        PROJECT_SPACE,
      );

      expect(assertSafeUrl).toHaveBeenCalledWith(
        'https://rss.arxiv.org/rss/cs.AI',
      );
      expect(upsertSubscription).toHaveBeenCalledWith(
        expect.objectContaining({
          spaceId: PROJECT_SPACE,
          userId: USER_A,
          feedId: FEED_ID,
          customTitle: 'Team Custom Feed Name',
        }),
      );
      expect(cacheDel).toHaveBeenCalledWith(
        `library:space:${PROJECT_SPACE}:feed-subscriptions`,
      );

      assertSafeUrl.mockRejectedValueOnce(
        new ForbiddenException('Private IP blocked'),
      );
      await expect(
        feedsController.updateSubscription(
          USER_A,
          FEED_ID,
          { url: 'http://127.0.0.1/internal-rss.xml' },
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(ForbiddenException);

      // Member B marks item read in shared project space: subscription verified by PROJECT_SPACE, read state stored for USER_B
      await feedsController.markItemRead(
        USER_B,
        ITEM_ID,
        { isRead: true },
        PROJECT_SPACE,
      );
      expect(resolveFeedItemUuid).toHaveBeenCalledWith(ITEM_ID, PROJECT_SPACE);
      expect(setItemReadState).toHaveBeenCalledWith(USER_B, ITEM_ID, true);

      // Unsubscribed space cannot mark arbitrary feed item as read
      await expect(
        feedsController.markItemRead(USER_B, ITEM_ID, { isRead: true }, USER_A),
      ).rejects.toThrow(NotFoundException);
    });

    it('resolves canonical DOI and arXiv feed identifiers inside the subscribed space', async () => {
      const findFirst = jest.fn().mockResolvedValue({ id: ITEM_ID });
      const repo = new FeedsRepository(
        fromPartial({
          feedItem: { findFirst },
        }),
      );

      await expect(
        repo.resolveFeedItemUuid('doi:10.1000/test-1', PROJECT_SPACE),
      ).resolves.toBe(ITEM_ID);
      await expect(
        repo.resolveFeedItemUuid(
          'https://doi.org/10.1000/test-1',
          PROJECT_SPACE,
        ),
      ).resolves.toBe(ITEM_ID);
      await expect(
        repo.resolveFeedItemUuid('arxiv:2401.12345v2', PROJECT_SPACE),
      ).resolves.toBe(ITEM_ID);

      expect(findFirst).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: expect.objectContaining({
            feed: { subscriptions: { some: { spaceId: PROJECT_SPACE } } },
            OR: expect.arrayContaining([{ doi: '10.1000/test-1' }]),
          }),
        }),
      );
      expect(findFirst).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([{ arxivId: '2401.12345v2' }]),
          }),
        }),
      );
    });

    it('only persists feed etag/lastModified after feedItem.createMany succeeds (E-13)', async () => {
      const feedUpdate = jest.fn().mockResolvedValue({ id: FEED_ID });
      const createMany = jest
        .fn()
        .mockRejectedValueOnce(new Error('Deadlock on feed_items'))
        .mockResolvedValueOnce({ count: 1 });
      const repo = new FeedsRepository(
        fromPartial({
          feed: {
            upsert: jest.fn().mockResolvedValue({
              id: FEED_ID,
              url: 'https://example.org/rss.xml',
              title: 'Journal Feed',
            }),
            update: feedUpdate,
          },
          feedItem: {
            findMany: jest.fn().mockResolvedValue([]),
            createMany,
          },
        }),
      );

      await expect(
        repo.persistFetchedFeedAndItems({
          feedUrl: 'https://example.org/rss.xml',
          etag: '"v1"',
          parsed: {
            format: 'rss2',
            feedTitle: 'Journal Feed',
            entries: [
              {
                id: 'entry-1',
                title: 'New Paper',
                url: 'https://example.org/p/1',
                doi: '10.1000/test-1',
                authors: ['Doe, Jane'],
                creators: [
                  {
                    firstName: 'Jane',
                    lastName: 'Doe',
                    fullName: 'Jane Doe',
                    creatorType: 'author',
                  },
                ],
                keywords: [],
                itemType: 'journalArticle',
              },
            ],
          },
        }),
      ).rejects.toThrow('Deadlock on feed_items');
      expect(feedUpdate).not.toHaveBeenCalled();

      await repo.persistFetchedFeedAndItems({
        feedUrl: 'https://example.org/rss.xml',
        etag: '"v1"',
        parsed: {
          format: 'rss2',
          feedTitle: 'Journal Feed',
          entries: [
            {
              id: 'entry-1',
              title: 'New Paper',
              url: 'https://example.org/p/1',
              doi: '10.1000/test-1',
              authors: ['Doe, Jane'],
              creators: [
                {
                  firstName: 'Jane',
                  lastName: 'Doe',
                  fullName: 'Jane Doe',
                  creatorType: 'author',
                },
              ],
              keywords: [],
              itemType: 'journalArticle',
            },
          ],
        },
      });
      expect(feedUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: FEED_ID },
          data: expect.objectContaining({ etag: '"v1"', errorCount: 0 }),
        }),
      );
    });

    it('acquires and releases Redis distributed scheduler lock in FeedsEngine.pollAllFeeds and skips when held elsewhere', async () => {
      const findActiveFeedsForPolling = jest.fn().mockResolvedValue([]);
      const mockRepo = fromPartial<FeedsRepository>({
        isAvailable: true,
        findActiveFeedsForPolling,
      });
      const redisClient = {
        set: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('OK'),
        eval: jest.fn().mockResolvedValue(1),
      };
      const mockCache = fromPartial<RedisCacheService>({
        isReady: () => true,
        getClient: () => redisClient as never,
      });

      const engine = new FeedsEngine(
        fromPartial({ fetchAcademicFeed: jest.fn() }),
        mockRepo,
        undefined,
        undefined,
        mockCache,
      );

      // Lock held by another worker -> skip DB sweep
      await engine.pollAllFeeds();
      expect(findActiveFeedsForPolling).not.toHaveBeenCalled();

      // Lock acquired -> run sweep and release via Lua eval
      await engine.pollAllFeeds();
      expect(redisClient.set).toHaveBeenLastCalledWith(
        'flux:feeds:scheduler-lock',
        expect.any(String),
        'EX',
        900,
        'NX',
      );
      expect(findActiveFeedsForPolling).toHaveBeenCalledTimes(1);
      expect(redisClient.eval).toHaveBeenCalledWith(
        expect.stringContaining('redis.call("get", KEYS[1])'),
        1,
        'flux:feeds:scheduler-lock',
        expect.any(String),
      );
    });
  });
});

import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  BadRequestException,
  CallHandler,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromPartial } from '@total-typescript/shoehorn';
import { lastValueFrom, of } from 'rxjs';
import { TransformInterceptor } from '@/core/http/interceptors/transform.interceptor';
import {
  BootstrapQueryDto,
  LibraryWorkspaceController,
} from '@/modules/library/catalog/controllers/workspace.controller';
import { CollectionsController } from '@/modules/library/catalog/controllers/collections.controller';
import { CursorPaginationQueryDto } from '@/modules/library/catalog/dto/item-query.dto';
import { LibraryBootstrapService } from '@/modules/library/catalog/services/bootstrap.service';
import { TypesService } from '@/modules/library/catalog/services/types.service';
import { SsrfGuardService } from '@/modules/library/core';
import { AttachmentStorageController } from '@/modules/library/extraction/controllers/attachment-storage.controller';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';
import { FeedsController } from '@/modules/library/ingestion/controllers/feeds.controller';
import { FeedItemsQueryDto } from '@/modules/library/ingestion/dto/feeds.dto';
import { FeedsRepository } from '@/modules/library/ingestion/repositories/feeds.repository';
import {
  canonicalizeFeedUrl,
  FeedsService,
} from '@/modules/library/ingestion/services/feeds.service';
import { SearchItemsQueryDto } from '@/modules/library/search/dto/search-items.dto';
import { SyncQueryDto } from '@/modules/library/sync/dto/sync.dto';

describe('Library Remediation Contracts, Space Feeds, Blob Ownership & SSRF Pinning', () => {
  const USER_A = '11111111-1111-4111-8111-111111111111';
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const PROJECT_SPACE = '33333333-3333-4333-8333-333333333333';
  const FEED_ID = '44444444-4444-4444-8444-444444444444';
  const ITEM_ID = '55555555-5555-4555-8555-555555555555';
  const BLOB_ID = '66666666-6666-4666-8666-666666666666';

  describe('Boolean & Array Query DTO Transforms under enableImplicitConversion: true (C-3, M-2)', () => {
    const validationPipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    it('preserves false/0 boolean strings instead of implicitly coercing them to true', async () => {
      const catalogDto = (await validationPipe.transform(
        {
          hasFile: 'false',
          hasPdf: '0',
          hasNotes: 'true',
          isStarred: 'false',
          onlyFlagged: '1',
          isRead: 'false',
          isRetracted: 'false',
          unfiled: 'false',
          includeSubcollections: 'false',
          recursive: '0',
          collectionIds: `${PROJECT_SPACE},${ITEM_ID}`,
        },
        { type: 'query', metatype: CursorPaginationQueryDto },
      )) as CursorPaginationQueryDto;

      expect(catalogDto.hasFile).toBe(false);
      expect(catalogDto.hasPdf).toBe(false);
      expect(catalogDto.hasNotes).toBe(true);
      expect(catalogDto.isStarred).toBe(false);
      expect(catalogDto.onlyFlagged).toBe(true);
      expect(catalogDto.isRead).toBe(false);
      expect(catalogDto.isRetracted).toBe(false);
      expect(catalogDto.unfiled).toBe(false);
      expect(catalogDto.includeSubcollections).toBe(false);
      expect(catalogDto.recursive).toBe(false);
      expect(catalogDto.collectionIds).toEqual([PROJECT_SPACE, ITEM_ID]);

      const bootstrapDto = (await validationPipe.transform(
        {
          includeItems: 'false',
          includeSubcollections: 'false',
          collectionIds: PROJECT_SPACE,
        },
        { type: 'query', metatype: BootstrapQueryDto },
      )) as BootstrapQueryDto;
      expect(bootstrapDto.includeItems).toBe(false);
      expect(bootstrapDto.includeSubcollections).toBe(false);
      expect(bootstrapDto.collectionIds).toEqual([PROJECT_SPACE]);

      const searchDto = (await validationPipe.transform(
        {
          includeSubcollections: 'false',
          hasFile: 'false',
          hasNotes: '0',
          includeFacets: 'false',
        },
        { type: 'query', metatype: SearchItemsQueryDto },
      )) as SearchItemsQueryDto;
      expect(searchDto.includeSubcollections).toBe(false);
      expect(searchDto.hasFile).toBe(false);
      expect(searchDto.hasNotes).toBe(false);
      expect(searchDto.includeFacets).toBe(false);

      const syncDto = (await validationPipe.transform(
        { compact: 'false' },
        { type: 'query', metatype: SyncQueryDto },
      )) as SyncQueryDto;
      expect(syncDto.compact).toBe(false);

      const feedQueryDto = (await validationPipe.transform(
        { forceRefresh: 'false', limit: '25' },
        { type: 'query', metatype: FeedItemsQueryDto },
      )) as FeedItemsQueryDto;
      expect(feedQueryDto.forceRefresh).toBe(false);
      expect(feedQueryDto.limit).toBe(25);
    });
  });

  describe('Workspace Bootstrap Envelope & Collections Reorder Contract (C-2, C-4)', () => {
    it('preserves full bootstrap object through TransformInterceptor and hydrates project feedSubscriptions', async () => {
      const findUserFeedSubscriptions = jest.fn(async () => [
        { id: 'sub-proj-1', spaceId: PROJECT_SPACE, feedId: FEED_ID },
      ]);
      const bootstrapService = new LibraryBootstrapService(
        fromPartial({ findUserFeedSubscriptions }),
        fromPartial({
          getCounts: jest.fn(async () => ({ total: 1 })),
          listItems: jest.fn(async () => ({
            items: [{ id: ITEM_ID }],
            meta: { hasNextPage: false, totalCount: 1 },
          })),
        }),
        fromPartial({
          getCollections: jest.fn(async () => ({
            collections: [{ id: 'col-1', name: 'Papers' }],
          })),
        }),
        fromPartial({ findAll: jest.fn(async () => []) }),
        new TypesService(),
      );

      const controller = new LibraryWorkspaceController(
        fromPartial({}),
        bootstrapService,
      );
      const interceptor = new TransformInterceptor(new Reflector());

      const context: Parameters<TransformInterceptor<unknown>['intercept']>[0] =
        fromPartial({
          getHandler: () =>
            LibraryWorkspaceController.prototype.getLibraryBootstrap,
          getClass: () => LibraryWorkspaceController,
          switchToHttp: () =>
            fromPartial({
              getResponse: () =>
                fromPartial({ sent: false, raw: { headersSent: false } }),
            }),
        });

      const rawResponse = await controller.getLibraryBootstrap(
        USER_A,
        fromPartial<BootstrapQueryDto>({ includeItems: true }),
        PROJECT_SPACE,
      );
      const next: CallHandler = { handle: () => of(rawResponse) };
      const wire = (await lastValueFrom(
        interceptor.intercept(context, next),
      )) as {
        success: boolean;
        data: Record<string, unknown>;
      };

      expect(wire.success).toBe(true);
      expect(Array.isArray(wire.data)).toBe(false);
      expect(wire.data.spaceId).toBe(PROJECT_SPACE);
      expect(wire.data.counts).toEqual({ total: 1 });
      expect(wire.data.collections).toEqual([{ id: 'col-1', name: 'Papers' }]);
      expect(wire.data.feedSubscriptions).toEqual([
        { id: 'sub-proj-1', spaceId: PROJECT_SPACE, feedId: FEED_ID },
      ]);
      expect(wire.data.items).toEqual([{ id: ITEM_ID }]);
      expect(findUserFeedSubscriptions).toHaveBeenCalledWith(PROJECT_SPACE);
    });

    it('normalizes FE { items: [{ id, parentId, sortOrder }] } payload in CollectionsController.reorderCollections', async () => {
      const reorderCollections = jest.fn(async () => ({ success: true }));
      const controller = new CollectionsController(
        fromPartial({ reorderCollections }),
      );

      await controller.reorderCollections(
        USER_A,
        {
          items: [{ id: ITEM_ID, parentId: null, sortOrder: 3 }],
        },
        undefined,
        PROJECT_SPACE,
      );

      expect(reorderCollections).toHaveBeenCalledWith(
        USER_A,
        [{ id: ITEM_ID, parentId: null, orderIndex: 3 }],
        PROJECT_SPACE,
      );
    });
  });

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
        feedsController.markItemRead(USER_B, ITEM_ID, { isRead: true }, 'user'),
      ).rejects.toThrow(NotFoundException);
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
            format: 'rss',
            feedTitle: 'Journal Feed',
            entries: [
              {
                title: 'New Paper',
                url: 'https://example.org/p/1',
                doi: '10.1000/test-1',
                authors: ['Doe, Jane'],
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
          format: 'rss',
          feedTitle: 'Journal Feed',
          entries: [
            {
              title: 'New Paper',
              url: 'https://example.org/p/1',
              doi: '10.1000/test-1',
              authors: ['Doe, Jane'],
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
  });

  describe('Blob Ownership & SSRF Pinned Lookup (S-1, S-2, S-3, S-11)', () => {
    it('blocks cross-tenant blob attachment, cross-space file streaming, and open redirects', async () => {
      const service = new AttachmentsService(
        fromPartial({
          findFirst: jest.fn().mockResolvedValue(null),
        }),
        fromPartial({ executeInTransaction: jest.fn() }),
        fromPartial({ itemExists: jest.fn().mockResolvedValue(true) }),
        fromPartial({
          verifyBlobOwnership: jest.fn().mockResolvedValue(false),
        }),
      );

      await expect(
        service.createAttachment(
          {
            userId: USER_B,
            itemId: ITEM_ID,
            filename: 'stolen.pdf',
            fileId: BLOB_ID,
          },
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(ForbiddenException);

      const storageController = new AttachmentStorageController(
        fromPartial({
          verifyBlobOwnership: jest.fn().mockResolvedValue(false),
          readOwnedFile: jest.fn(),
        }),
        fromPartial({
          hasActiveAttachmentForFileInSpace: jest.fn().mockResolvedValue(false),
          getItemAttachment: jest.fn().mockResolvedValue({
            attachment: {
              id: 'att-ext',
              filename: 'link.pdf',
              fileId: null,
              url: 'https://evil.example.com/phishing',
            },
          }),
        }),
      );

      await expect(
        storageController.streamLibraryFile(
          USER_B,
          BLOB_ID,
          fromPartial({}),
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        storageController.streamAttachmentContent(
          USER_B,
          'att-ext',
          fromPartial({ headers: {} }),
          fromPartial({ redirect: jest.fn() }),
          undefined,
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('pins outbound HTTP requests directly to the pre-validated IP without re-querying DNS', async () => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hostHeader: req.headers.host,
            ok: true,
          }),
        );
      });

      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve()),
      );

      try {
        const addr = server.address() as AddressInfo;
        // Hostname .invalid never resolves in real DNS; fetchWithPinnedIp must connect using pinned 127.0.0.1
        const response = await SsrfGuardService.fetchWithPinnedIp(
          `http://rebind-test.invalid:${addr.port}/feed.json`,
          '127.0.0.1',
          {
            method: 'GET',
            headers: new Headers({ Accept: 'application/json' }),
            signal: AbortSignal.timeout(5000),
          },
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          hostHeader: string;
          ok: boolean;
        };
        expect(body).toEqual({
          hostHeader: `rebind-test.invalid:${addr.port}`,
          ok: true,
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});

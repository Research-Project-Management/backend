import { CallHandler, ValidationPipe } from '@nestjs/common';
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
import { FeedItemsQueryDto } from '@/modules/library/ingestion/dto/feeds.dto';
import { SearchItemsQueryDto } from '@/modules/library/search/dto/search-items.dto';
import { SyncQueryDto } from '@/modules/library/sync/dto/sync.dto';

describe('Library Catalog Query DTO & Bootstrap Envelope Contracts', () => {
  const USER_A = '11111111-1111-4111-8111-111111111111';
  const PROJECT_SPACE = '33333333-3333-4333-8333-333333333333';
  const FEED_ID = '44444444-4444-4444-8444-444444444444';
  const ITEM_ID = '55555555-5555-4555-8555-555555555555';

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
        PROJECT_SPACE,
        fromPartial<BootstrapQueryDto>({ includeItems: true }),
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
        PROJECT_SPACE,
      );

      expect(reorderCollections).toHaveBeenCalledWith(
        USER_A,
        [{ id: ITEM_ID, parentId: null, orderIndex: 3 }],
        PROJECT_SPACE,
      );
    });

    it('rejects a legacy reader route segment before it reaches UUID-scoped queries', async () => {
      const controller = new LibraryWorkspaceController(
        fromPartial({}),
        fromPartial({ getBootstrap: jest.fn() }),
      );

      await expect(
        controller.getLibraryBootstrap(USER_A, 'reader'),
      ).rejects.toThrow('spaceId must be a UUID or user');
    });
  });
});

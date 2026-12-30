import {
  BadRequestException,
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { QueryRepository } from '@/modules/library/catalog/repositories/query.repository';
import { CommandRepository } from '@/modules/library/catalog/repositories/command.repository';
import {
  CreateItemData,
  UpdateItemData,
  ItemDetail,
  ItemTransactionContext,
} from '@/modules/library/core/types/bibliographic.types';
import {
  sanitizeItemTitle,
  normalizeSpaceId,
  resolveSpaceId,
  TransactionHelpers,
  executeWithPostCommit,
  UNIT_OF_WORK,
  IUnitOfWork,
  LIBRARY_EVENT_TYPES,
  buildItemCreatedOutboxPayload,
  LibraryItemSource,
  ItemsMapper,
  SEARCH_FACADE,
  ISearchFacade,
} from '@/modules/library/core';
import { RedisCacheService } from '@/core';
import { SchemaValidatorService } from './schema-validator.service';
import { ItemCacheCoordinator } from './item-cache.service';
import {
  executeBulkSoftDeleteInTx,
  executeBulkRestoreInTx,
  executeBulkPurgeInTx,
  executeEmptyTrashInTx,
  executePurgeExpiredTrashInTx,
} from '../repositories/command-bulk.repository';
import {
  asRecord,
  getNumberField,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

function isCreateItemDataPayload(
  value: Record<string, unknown>,
): value is CreateItemData {
  return typeof value.title === 'string' && value.title.trim().length > 0;
}
@Injectable()
export class ItemService {
  private readonly logger = new Logger(ItemService.name);
  private readonly cacheCoordinator: ItemCacheCoordinator;
  constructor(
    private readonly queryRepo: QueryRepository,
    private readonly command: CommandRepository,
    @Optional() @Inject(UNIT_OF_WORK) private readonly libraryTx: IUnitOfWork,
    @Optional() _tagsService?: unknown,
    @Optional() private readonly validator?: SchemaValidatorService,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() cacheCoordinator?: ItemCacheCoordinator,
    @Optional()
    @Inject(SEARCH_FACADE)
    private readonly searchFacade?: ISearchFacade,
  ) {
    this.cacheCoordinator = cacheCoordinator ?? new ItemCacheCoordinator(cache);
  }
  private stripPersonalOverlayForSharedScope(
    item: ItemDetail | Record<string, unknown>,
    spaceId?: string | null,
  ): ItemDetail | Record<string, unknown> {
    if (!spaceId || !item || typeof item !== 'object') return item;
    const clone: Record<string, unknown> = { ...asRecord(item) };
    for (const k of [
      'isStarred',
      'starred',
      'isRead',
      'readStatus',
      'rating',
      'currentPage',
      'lastReadPage',
      'scrollPosition',
      'lastOpenedAt',
      'lastReadAt',
      'isMyPublication',
      'states',
      'publications',
    ]) {
      delete clone[k];
    }
    return clone;
  }

  async invalidateItemCache(
    id: string,
    userId?: string,
    spaceId?: string,
    options?: { skipScopeInvalidation?: boolean },
  ): Promise<void> {
    return this.cacheCoordinator.invalidateItemCache(
      id,
      userId,
      spaceId,
      options,
    );
  }

  async invalidateScopeListCache(
    userId: string,
    spaceId?: string,
  ): Promise<void> {
    return this.cacheCoordinator.invalidateScopeListCache(userId, spaceId);
  }

  private async invalidateBulkItemsCache(
    itemIds: string[],
    userId: string,
    spaceId?: string,
    additionalSpaceIds?: Array<string | null | undefined>,
  ): Promise<void> {
    return this.cacheCoordinator.invalidateBulkItemsCache(
      itemIds,
      userId,
      spaceId,
      additionalSpaceIds,
    );
  }

  // ===========================================================================
  // 2. CATALOG READER ROLE (Item Lookup)
  // ===========================================================================

  async getItem(userId: string, id: string, spaceId?: string) {
    const item = await this.queryRepo.findById(userId, id, spaceId);
    return item
      ? (ItemsMapper.mapFlattenedState(item, userId) ??
          ItemsMapper.toDomain(item))
      : null;
  }

  // ===========================================================================
  // 3. CATALOG WRITER ROLE (Create, Update, Publication State, Reindex, Soft-Delete)
  // ===========================================================================

  async createItem(
    userId: string,
    data: CreateItemData,
    context?: Partial<ItemTransactionContext> & {
      spaceId?: string;
      source?: LibraryItemSource;
      idempotencyKey?: string;
      correlationId?: string;
    },
    spaceId?: string,
  ): Promise<ItemDetail> {
    const dataRec = asRecord(data);
    const dataEf = isRecord(data.extraFields) ? data.extraFields : {};
    const fallbackTitle =
      data.title ??
      getStringField(dataRec, 'caseName') ??
      getStringField(dataRec, 'nameOfAct') ??
      getStringField(dataRec, 'subject') ??
      getStringField(dataEf, 'caseName') ??
      getStringField(dataEf, 'nameOfAct') ??
      getStringField(dataEf, 'subject');
    const cleanTitle = sanitizeItemTitle(fallbackTitle);
    if (!cleanTitle)
      throw new UnprocessableEntityException('Item title cannot be empty');
    data.title = cleanTitle;
    const isPreNormalized = Boolean(dataRec.isPreNormalized);
    const valRes = this.validator?.validateAndSanitizeItem
      ? this.validator.validateAndSanitizeItem(data.itemType, data)
      : { sanitizedItem: data, warnings: [] };
    const sanitizedCandidate: Record<string, unknown> = {
      ...valRes.sanitizedItem,
      title: getStringField(valRes.sanitizedItem, 'title') || cleanTitle,
    };
    const itemPayload: CreateItemData = isCreateItemDataPayload(
      sanitizedCandidate,
    )
      ? sanitizedCandidate
      : data;
    if (isPreNormalized && itemPayload && typeof itemPayload === 'object') {
      Object.defineProperty(itemPayload, 'isPreNormalized', {
        value: true,
        enumerable: false,
        configurable: true,
      });
    }
    const effectiveSpaceId = normalizeSpaceId(
      spaceId || context?.spaceId || itemPayload.spaceId,
    );
    const execute = async (
      tx: Prisma.TransactionClient,
      helpers: TransactionHelpers,
    ) => {
      const item = await this.command.create(
        userId,
        itemPayload,
        tx,
        effectiveSpaceId,
      );
      const domainCreated = (ItemsMapper.mapFlattenedState(item, userId) ??
        ItemsMapper.toDomain(item)) as ItemDetail;
      const sharedCreatedData = this.stripPersonalOverlayForSharedScope(
        domainCreated,
        effectiveSpaceId,
      );
      await helpers.appendChange(
        { userId, spaceId: effectiveSpaceId },
        {
          entityType: 'Item',
          entityId: item.id,
          action: 'create',
          version: item.version,
          data: sharedCreatedData,
        },
      );
      const payload = buildItemCreatedOutboxPayload({
        itemId: item.id,
        userId,
        spaceId: effectiveSpaceId,
        title: item.title,
        source: context?.source ?? 'manual',
        doi: item.doi,
      });
      await helpers.publishOutbox(
        { userId, spaceId: effectiveSpaceId },
        item.id,
        LIBRARY_EVENT_TYPES.ITEM_CREATED,
        payload,
      );
      const createdItemAttachments = Array.isArray(
        (item as { attachments?: unknown[] }).attachments,
      )
        ? (
            item as {
              attachments: Array<{
                id?: string;
                fileId?: string | null;
                url?: string | null;
                mimeType?: string | null;
                filename?: string | null;
                linkMode?: string | null;
                extractionStatus?: string | null;
              }>;
            }
          ).attachments
        : [];
      for (const attachment of createdItemAttachments) {
        if (!attachment?.id) continue;
        const attRec = asRecord(attachment);
        const rawSize = attRec.size;
        const isPdf =
          attachment.mimeType === 'application/pdf' ||
          Boolean(
            attachment.filename &&
            attachment.filename.toLowerCase().endsWith('.pdf'),
          );
        const hasRealSizeOrKey =
          (typeof rawSize === 'number' || typeof rawSize === 'bigint'
            ? Number(rawSize) > 0
            : false) || Boolean(attRec.storageKey);
        const hasStoredBinary =
          attachment.linkMode !== 'linked_url' &&
          hasRealSizeOrKey &&
          Boolean(
            attachment.fileId ||
            (attachment.url && !attachment.url.startsWith('http')),
          );
        if (
          isPdf &&
          hasStoredBinary &&
          (!attachment.extractionStatus ||
            attachment.extractionStatus === 'PENDING')
        ) {
          await helpers.publishOutbox(
            { userId, spaceId: effectiveSpaceId },
            attachment.id,
            LIBRARY_EVENT_TYPES.ATTACHMENT_EXTRACTION_REQUESTED,
            {
              attachmentId: attachment.id,
              itemId: item.id,
              userId,
              spaceId: effectiveSpaceId,
            },
          );
        }
      }
      return domainCreated;
    };
    if (context?.tx && context?.helpers) {
      if (context.helpers.onAfterCommit) {
        context.helpers.onAfterCommit(() =>
          this.invalidateScopeListCache(userId, effectiveSpaceId),
        );
        return execute(context.tx, context.helpers);
      }
      const res = await execute(context.tx, context.helpers);
      await this.invalidateScopeListCache(userId, effectiveSpaceId);
      return res;
    }
    if (context?.tx) {
      throw new BadRequestException(
        'ItemService.createItem requires both tx and helpers when running inside an external transaction',
      );
    }
    return executeWithPostCommit(
      this.libraryTx,
      (tx, helpers) => execute(tx, helpers),
      () => this.invalidateScopeListCache(userId, effectiveSpaceId),
    );
  }
  async updateItem(
    userId: string,
    id: string,
    expectedVersion: number | undefined,
    data: UpdateItemData,
    context?: ItemTransactionContext,
    spaceId?: string,
  ): Promise<ItemDetail> {
    if (data.title !== undefined) {
      const cleanTitle = sanitizeItemTitle(data.title);
      if (!cleanTitle) {
        throw new UnprocessableEntityException('Item title cannot be empty');
      }
      data.title = cleanTitle;
    }
    let resolvedSpaceId = normalizeSpaceId(spaceId);
    const effectiveExpectedVersion =
      expectedVersion ?? getNumberField(asRecord(data), 'expectedVersion');
    const executeUpdate = async (
      tx: Prisma.TransactionClient,
      helpers: TransactionHelpers,
    ): Promise<ItemDetail> => {
      let targetItemType = data.itemType;
      if (!targetItemType && this.validator?.validateAndSanitizeItem) {
        const existing = this.queryRepo.findSummaryById
          ? await this.queryRepo.findSummaryById(userId, id, tx, spaceId)
          : await this.queryRepo.findById(
              userId,
              id,
              spaceId,
              tx,
              false,
              false,
            );
        if (existing) {
          targetItemType =
            existing.itemType ||
            getStringField(asRecord(existing), 'type') ||
            'journalArticle';
        }
      }
      let updatePayload = data;
      if (targetItemType) {
        const valRes = this.validator?.validateAndSanitizeItem
          ? this.validator.validateAndSanitizeItem(targetItemType, data)
          : { sanitizedItem: data, warnings: [] };
        updatePayload = valRes.sanitizedItem;
      }
      const updated = await this.command.update(
        userId,
        id,
        effectiveExpectedVersion,
        updatePayload,
        tx,
        resolvedSpaceId,
      );
      const updatedRec = updated as {
        spaceId?: string | null;
        createdById?: string;
      };
      const effectiveSpaceId =
        resolvedSpaceId ||
        updatedRec.spaceId ||
        (updatedRec.spaceId && updatedRec.spaceId !== userId
          ? updatedRec.spaceId
          : undefined);
      resolvedSpaceId = effectiveSpaceId;
      const eventScope = { userId, spaceId: effectiveSpaceId };
      const domainUpdated = (ItemsMapper.mapFlattenedState(updated, userId) ??
        ItemsMapper.toDomain(updated)) as ItemDetail;
      const sharedUpdatedData = this.stripPersonalOverlayForSharedScope(
        domainUpdated,
        effectiveSpaceId,
      );
      const updatedFields = Object.keys(data);
      await helpers.appendChange(eventScope, {
        entityType: 'Item',
        entityId: id,
        action: 'update',
        version: updated.version,
        data: sharedUpdatedData,
      });
      await helpers.publishOutbox(
        eventScope,
        id,
        LIBRARY_EVENT_TYPES.ITEM_UPDATED,
        {
          ...asRecord(sharedUpdatedData),
          updatedFields,
        },
      );
      return domainUpdated;
    };
    if (context) {
      if (context.helpers?.onAfterCommit) {
        context.helpers.onAfterCommit(() =>
          this.invalidateItemCache(id, userId, resolvedSpaceId),
        );
      }
      return executeUpdate(context.tx, context.helpers);
    }
    return executeWithPostCommit(
      this.libraryTx,
      (tx, helpers) => executeUpdate(tx, helpers),
      () => this.invalidateItemCache(id, userId, resolvedSpaceId),
    );
  }
  async setMyPublication(
    userId: string,
    id: string,
    isMyPublication: boolean,
    options?: {
      contributorId?: string | null;
      isPublic?: boolean;
      openAccessLicense?: string | null;
      includeAttachments?: boolean;
      includeNotes?: boolean;
      authorshipConfirmed?: boolean;
      spaceId?: string;
    },
  ): Promise<ItemDetail> {
    let resolvedSpaceId: string | undefined;
    return executeWithPostCommit(
      this.libraryTx,
      async (tx, helpers) => {
        const updated = await this.command.setMyPublication(
          userId,
          id,
          isMyPublication,
          options,
          tx,
        );
        const updatedRec = updated as {
          spaceId?: string | null;
          createdById?: string;
        };
        const effectiveSpaceId =
          normalizeSpaceId(options?.spaceId) ||
          updatedRec.spaceId ||
          (updatedRec.spaceId && updatedRec.spaceId !== userId
            ? updatedRec.spaceId
            : undefined);
        resolvedSpaceId = effectiveSpaceId;
        const isSharedProjectItem = Boolean(effectiveSpaceId);
        // Personal UserPublication in a shared project must emit to the user's personal sync stream
        const eventScope = isSharedProjectItem
          ? { userId, spaceId: undefined }
          : { userId, spaceId: effectiveSpaceId };
        const domainItem = (ItemsMapper.mapFlattenedState(updated, userId) ??
          ItemsMapper.toDomain(updated)) as ItemDetail;
        await helpers.appendChange(eventScope, {
          entityType: isSharedProjectItem ? 'UserPublication' : 'Item',
          entityId: isSharedProjectItem ? `${userId}:${id}` : id,
          action: 'update',
          version: updated.version,
          data: isSharedProjectItem
            ? {
                itemId: id,
                userId,
                spaceId: effectiveSpaceId,
                isMyPublication,
              }
            : domainItem,
        });
        await helpers.publishOutbox(
          eventScope,
          id,
          LIBRARY_EVENT_TYPES.ITEM_UPDATED,
          domainItem,
        );
        return domainItem;
      },
      () => this.invalidateItemCache(id, userId, resolvedSpaceId),
    );
  }
  async reindexItem(userId: string, id: string, spaceId?: string) {
    const item = await this.queryRepo.findById(userId, id, spaceId);
    if (!item) {
      throw new NotFoundException(`Item ${id} not found in user library`);
    }
    const effectiveSpaceId =
      normalizeSpaceId(spaceId) ?? item.spaceId ?? undefined;
    const eventScope = { userId, spaceId: effectiveSpaceId };
    await this.libraryTx.executeInTransaction(async (_tx, helpers) => {
      await helpers.publishOutbox(
        eventScope,
        id,
        LIBRARY_EVENT_TYPES.ITEM_REINDEXED,
        {
          itemId: id,
          userId,
          spaceId: effectiveSpaceId,
        },
      );
    });
    if (this.searchFacade?.reindexItem) {
      await this.searchFacade
        .reindexItem({
          id,
          userId,
          spaceId: effectiveSpaceId,
        })
        .catch(() => {});
    }
    return {
      success: true,
      message: 'Item re-indexing requested',
      itemId: id,
    };
  }
  async deleteItem(
    userId: string,
    id: string,
    expectedVersion?: number,
    context?: ItemTransactionContext,
    spaceId?: string,
    skipScopeInvalidation?: boolean,
  ): Promise<boolean> {
    const validSpaceId = normalizeSpaceId(spaceId);
    const executeDelete = async (
      tx: Prisma.TransactionClient,
      helpers: TransactionHelpers,
    ): Promise<boolean> => {
      const deleted = await this.command.softDelete(
        userId,
        id,
        expectedVersion,
        tx,
        validSpaceId,
      );
      if (deleted) {
        const eventScope = { userId, spaceId: validSpaceId };
        const deletedAt = new Date();
        await helpers.recordTombstone(eventScope, {
          entityType: 'Item',
          entityId: id,
        });
        await helpers.appendChange(eventScope, {
          entityType: 'Item',
          entityId: id,
          action: 'delete',
          version: 0,
          data: { id, deletedAt: deletedAt.toISOString() },
        });
        await helpers.publishOutbox(
          eventScope,
          id,
          LIBRARY_EVENT_TYPES.ITEM_DELETED,
          { id, deletedAt, spaceId: validSpaceId, cascadedInTx: true },
        );
      }
      return deleted;
    };
    if (context) {
      const deleted = await executeDelete(context.tx, context.helpers);
      if (deleted) {
        context.helpers?.onAfterCommit?.(() =>
          this.invalidateItemCache(id, userId, validSpaceId, {
            skipScopeInvalidation,
          }),
        );
      }
      return deleted;
    }
    return executeWithPostCommit(
      this.libraryTx,
      (tx, helpers) => executeDelete(tx, helpers),
      async (deleted) => {
        if (deleted) {
          await this.invalidateItemCache(id, userId, validSpaceId, {
            skipScopeInvalidation,
          });
        }
      },
    );
  }
  // ===========================================================================
  // 4. CATALOG TRASH & BULK OPERATIONS ROLE (Restore, Purge, Bulk Trash, Empty Trash)
  // ===========================================================================

  async restoreItem(
    userId: string,
    id: string,
    expectedVersion?: number,
    spaceId?: string,
    skipScopeInvalidation?: boolean,
  ) {
    const validSpaceId = normalizeSpaceId(spaceId);
    return executeWithPostCommit(
      this.libraryTx,
      async (tx, helpers) => {
        const restored = await this.command.restore(
          userId,
          id,
          expectedVersion,
          tx,
          validSpaceId,
        );
        const restoredRec = restored as {
          spaceId?: string | null;
          createdById?: string;
        };
        const effectiveSpaceId =
          validSpaceId ||
          restoredRec.spaceId ||
          (restoredRec.spaceId && restoredRec.spaceId !== userId
            ? restoredRec.spaceId
            : undefined);
        const eventScope = { userId, spaceId: effectiveSpaceId };
        const domainItem = (ItemsMapper.mapFlattenedState(restored, userId) ??
          ItemsMapper.toDomain(restored)) as ItemDetail;
        const sharedRestoredData = {
          ...this.stripPersonalOverlayForSharedScope(
            domainItem,
            effectiveSpaceId,
          ),
          isRestored: true,
        };
        await helpers.appendChange(eventScope, {
          entityType: 'Item',
          entityId: id,
          action: 'update',
          version: restored.version,
          data: sharedRestoredData,
        });
        await helpers.removeTombstone(eventScope, 'Item', id);
        await helpers.publishOutbox(
          eventScope,
          id,
          LIBRARY_EVENT_TYPES.ITEM_RESTORED,
          {
            itemId: id,
            userId,
            spaceId: effectiveSpaceId,
            restoredAt: new Date().toISOString(),
            cascadedInTx: true,
          },
        );
        return domainItem;
      },
      () =>
        this.invalidateItemCache(id, userId, validSpaceId, {
          skipScopeInvalidation,
        }),
    );
  }

  async purgeItem(
    userId: string,
    id: string,
    spaceId?: string,
    skipScopeInvalidation?: boolean,
  ): Promise<boolean> {
    const validSpaceId = normalizeSpaceId(spaceId);
    let storagePathsToDelete: string[] = [];
    const purged = await executeWithPostCommit(
      this.libraryTx,
      async (tx, helpers) => {
        const purgeRes = this.command.purgeWithStoragePaths
          ? await this.command.purgeWithStoragePaths(
              userId,
              id,
              tx,
              validSpaceId,
              { skipStorageDelete: true },
            )
          : {
              purged: await this.command.purge(userId, id, tx, validSpaceId),
              storagePaths: [] as string[],
            };
        if (purgeRes.purged) {
          storagePathsToDelete = purgeRes.storagePaths;
          const eventScope = { userId, spaceId: validSpaceId };
          await helpers.recordTombstone(eventScope, {
            entityType: 'Item',
            entityId: id,
          });
          await helpers.appendChange(eventScope, {
            entityType: 'Item',
            entityId: id,
            action: 'delete',
            version: 0,
          });
          await helpers.publishOutbox(
            eventScope,
            id,
            LIBRARY_EVENT_TYPES.ITEM_PURGED,
            {
              itemId: id,
              itemIds: [id],
              userId,
              spaceId: validSpaceId,
              filePaths: [],
              purgedAt: new Date().toISOString(),
              cascadedInTx: true,
              storageDeletedInTx: true,
            },
          );
        }
        return purgeRes.purged;
      },
      async (wasPurged) => {
        if (wasPurged) {
          await this.invalidateItemCache(id, userId, validSpaceId, {
            skipScopeInvalidation,
          });
        }
      },
    );
    if (storagePathsToDelete.length > 0) {
      await this.command.deleteStorageFilesBatch(storagePathsToDelete, {
        spaceId: resolveSpaceId({ userId, spaceId: validSpaceId }),
      });
    }
    return purged;
  }

  async bulkTrash(userId: string, itemIds: string[], spaceId?: string) {
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return {
        success: true,
        trashedCount: 0,
        succeededIds: [] as string[],
        failedIds: [] as string[],
      };
    }
    const validSpaceId = normalizeSpaceId(spaceId);
    const { succeededIds, failedIds } = await executeWithPostCommit(
      this.libraryTx,
      (tx, helpers) =>
        executeBulkSoftDeleteInTx({
          command: this.command,
          userId,
          itemIds,
          tx,
          helpers,
          validSpaceId,
        }),
      async (res) => {
        if (res.succeededIds.length > 0) {
          await this.invalidateBulkItemsCache(
            res.succeededIds,
            userId,
            validSpaceId,
          );
        }
      },
    );
    return {
      success: true,
      trashedCount: succeededIds.length,
      succeededIds,
      failedIds,
    };
  }
  async bulkRestore(userId: string, itemIds: string[], spaceId?: string) {
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return {
        success: true,
        restoredCount: 0,
        succeededIds: [] as string[],
        failedIds: [] as string[],
      };
    }
    const validSpaceId = normalizeSpaceId(spaceId);
    const { succeededIds, failedIds } = await executeWithPostCommit(
      this.libraryTx,
      (tx, helpers) =>
        executeBulkRestoreInTx({
          command: this.command,
          query: this.queryRepo,
          userId,
          itemIds,
          tx,
          helpers,
          validSpaceId,
        }),
      async (res) => {
        if (res.succeededIds.length > 0) {
          await this.invalidateBulkItemsCache(
            res.succeededIds,
            userId,
            validSpaceId,
            res.restoredItems.map((r) => r.spaceId),
          );
        }
      },
    );
    return {
      success: true,
      restoredCount: succeededIds.length,
      succeededIds,
      failedIds,
    };
  }
  async bulkPurge(userId: string, itemIds: string[], spaceId?: string) {
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return {
        success: true,
        purgedCount: 0,
        succeededIds: [] as string[],
        failedIds: [] as string[],
      };
    }
    const validSpaceId = normalizeSpaceId(spaceId);
    const { succeededIds, failedIds, fileIdsToDelete } =
      await executeWithPostCommit(
        this.libraryTx,
        (tx, helpers) =>
          executeBulkPurgeInTx({
            command: this.command,
            userId,
            itemIds,
            tx,
            helpers,
            validSpaceId,
          }),
        async (res) => {
          if (res.succeededIds.length > 0) {
            await this.invalidateBulkItemsCache(
              res.succeededIds,
              userId,
              validSpaceId,
            );
          }
        },
      );
    if (fileIdsToDelete.length > 0) {
      await this.command.deleteStorageFilesBatch(fileIdsToDelete, {
        spaceId: resolveSpaceId({ userId, spaceId: validSpaceId }),
      });
    }
    return {
      success: true,
      purgedCount: succeededIds.length,
      succeededIds,
      failedIds,
    };
  }
  async emptyTrash(userId: string, spaceId?: string) {
    const validSpaceId = normalizeSpaceId(spaceId);
    const { succeededIds, failedIds, fileIdsToDelete } =
      await executeWithPostCommit(
        this.libraryTx,
        (tx, helpers) =>
          executeEmptyTrashInTx({
            command: this.command,
            userId,
            tx,
            helpers,
            validSpaceId,
          }),
        async (res) => {
          if (res.succeededIds.length > 0)
            await this.invalidateBulkItemsCache(
              res.succeededIds,
              userId,
              validSpaceId,
            );
        },
      );
    if (fileIdsToDelete.length > 0)
      await this.command.deleteStorageFilesBatch(fileIdsToDelete, {
        spaceId: resolveSpaceId({ userId, spaceId: validSpaceId }),
      });
    return {
      success: true,
      purgedCount: succeededIds.length,
      succeededIds,
      failedIds,
    };
  }
  async purgeExpiredTrash(retentionDays: number = 30, limit: number = 200) {
    let storagePathsToDelete: string[] = [];
    let storageDeletesToDelete: Array<{ fileId: string; spaceId?: string }> =
      [];
    let purgedItemsList: Array<{
      id: string;
      userId: string;
      spaceId: string | null;
    }> = [];
    const invalidatePurgedItems = async () => {
      if (purgedItemsList.length === 0) return;
      const itemsByUser = new Map<
        string,
        { itemIds: string[]; spaceIds: Array<string | null> }
      >();
      for (const it of purgedItemsList) {
        const entry = itemsByUser.get(it.userId) ?? {
          itemIds: [],
          spaceIds: [],
        };
        entry.itemIds.push(it.id);
        entry.spaceIds.push(it.spaceId);
        itemsByUser.set(it.userId, entry);
      }
      await Promise.all(
        Array.from(itemsByUser.entries()).map(
          ([uid, { itemIds: ids, spaceIds }]) =>
            this.invalidateBulkItemsCache(ids, uid, undefined, spaceIds),
        ),
      );
    };
    const result = await executeWithPostCommit(
      this.libraryTx,
      async (tx, helpers) => {
        const res = await executePurgeExpiredTrashInTx({
          command: this.command,
          retentionDays,
          limit,
          tx,
          helpers,
        });
        storagePathsToDelete = res.storagePaths;
        storageDeletesToDelete = res.storageDeletes ?? [];
        purgedItemsList = res.expiredItems ?? [];
        return res;
      },
      () => invalidatePurgedItems(),
    );
    if (storageDeletesToDelete.length > 0) {
      await this.command.deleteStorageFileEntries(storageDeletesToDelete);
    } else if (storagePathsToDelete.length > 0) {
      await this.command.deleteStorageFilesBatch(storagePathsToDelete);
    }
    return result;
  }
}

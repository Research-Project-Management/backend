import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RedisCacheService } from '@/core';
import {
  CATALOG_FACADE,
  ICatalogFacade,
  ITEM_CACHE_INVALIDATOR,
  IItemCacheInvalidator,
  LIBRARY_EVENT_TYPES,
  normalizeSpaceId,
  formatAttachmentFilename,
  resolveFileExtension,
  sanitizeFilenameStem,
  DEFAULT_RENAME_PATTERN,
  TransactionHelpers,
  executeStandardLibraryCacheInvalidation,
  UNIT_OF_WORK,
  IUnitOfWork,
  getErrorMessage,
  getStringField,
} from '@/modules/library/core';
import { AttachmentsRepository } from '@/modules/library/extraction/repositories/attachments.repository';
import type {
  RenameAttachmentDto,
  BatchRenameAttachmentsDto,
} from '@/modules/library/extraction/dto/attachments.dto';
import { UserId, AttachmentId, SpaceId } from '@/modules/library/core';

@Injectable()
export class AttachmentRenamerService {
  private readonly logger = new Logger(AttachmentRenamerService.name);

  constructor(
    private readonly attachmentsRepo: AttachmentsRepository,
    @Optional()
    @Inject(CATALOG_FACADE)
    private readonly catalogFacade?: ICatalogFacade,
    @Optional()
    private readonly cache?: RedisCacheService,
    @Optional()
    @Inject(UNIT_OF_WORK)
    private readonly libraryTx?: IUnitOfWork,
    @Optional()
    @Inject(ITEM_CACHE_INVALIDATOR)
    private readonly cacheCoordinator?: IItemCacheInvalidator,
  ) {}

  private async invalidateAttachmentCache(
    itemId: string,
    userId: string,
    spaceId?: string,
  ): Promise<void> {
    await executeStandardLibraryCacheInvalidation(
      this.cacheCoordinator ?? this.catalogFacade,
      this.cache,
      { userId, spaceId: spaceId, itemIds: [itemId] },
      (msg) =>
        this.logger.warn(
          `Failed to invalidate attachment rename cache: ${msg}`,
        ),
    );
  }

  private async assertItemExists(
    userId: string,
    itemId: string,
    spaceId?: string,
  ): Promise<void> {
    if (this.catalogFacade) {
      const exists = await this.catalogFacade.itemExists(
        userId,
        itemId,
        spaceId,
      );
      if (!exists) {
        throw new NotFoundException(`Item ${itemId} not found`);
      }
    }
  }

  async renameAttachment(
    userId: UserId | string,
    attachmentId: AttachmentId | string,
    dto: RenameAttachmentDto,
    spaceId?: SpaceId | string,
  ) {
    const validSpaceId = normalizeSpaceId(spaceId);
    const attachment = await this.attachmentsRepo.findFirst(
      {
        id: attachmentId,
        deletedAt: null,
        item: { spaceId: validSpaceId || userId, deletedAt: null },
      },
      {
        item: {
          include: {
            contributors: {
              orderBy: { orderIndex: 'asc' },
            },
          },
        },
      },
    );

    if (!attachment) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }

    await this.assertItemExists(userId, attachment.itemId, spaceId);

    const oldFilename = attachment.filename || 'document.pdf';
    let newFilename = '';

    if (dto.filename && dto.filename.trim()) {
      const ext = resolveFileExtension(oldFilename);
      const extCleanupRegex = new RegExp(
        `(?:${ext.replace('.', '\\.')}|\\.[a-zA-Z0-9]{2,5})+$`,
        'i',
      );
      const cleanStem = sanitizeFilenameStem(
        dto.filename.trim().replace(extCleanupRegex, ''),
      );
      newFilename = `${cleanStem}${ext}`;
    } else {
      const pattern = dto.pattern || DEFAULT_RENAME_PATTERN;
      newFilename = formatAttachmentFilename(
        pattern,
        attachment.item,
        oldFilename,
      );
    }

    if (oldFilename === newFilename) {
      return { attachment, oldFilename, newFilename };
    }

    const effectiveSpaceId =
      validSpaceId || getStringField(attachment.item, 'spaceId') || undefined;

    let updated: Awaited<
      ReturnType<typeof this.attachmentsRepo.renameAttachment>
    >;
    let ranPostCommitHook = false;
    if (typeof this.libraryTx?.executeInTransaction === 'function') {
      updated = await this.libraryTx.executeInTransaction(
        async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
          ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
          const renamed = await this.attachmentsRepo.renameAttachment(
            attachmentId,
            newFilename,
            attachment.fileId ?? undefined,
            tx,
          );
          const eventScope = { userId, spaceId: effectiveSpaceId };
          await helpers.appendChange(eventScope, {
            entityType: 'Attachment',
            entityId: attachmentId,
            action: 'update',
            version: 1,
            data: renamed ?? {
              id: attachmentId,
              itemId: attachment.itemId,
              filename: newFilename,
            },
          });
          await helpers.publishOutbox(
            eventScope,
            attachmentId,
            LIBRARY_EVENT_TYPES.ATTACHMENT_UPDATED,
            renamed ?? {
              id: attachmentId,
              itemId: attachment.itemId,
              filename: newFilename,
            },
          );
          await helpers.publishOutbox(
            eventScope,
            attachment.itemId,
            LIBRARY_EVENT_TYPES.ITEM_UPDATED,
            {
              id: attachment.itemId,
              attachmentId,
              filename: newFilename,
            },
          );
          helpers?.onAfterCommit?.(() =>
            this.invalidateAttachmentCache(
              attachment.itemId,
              userId,
              effectiveSpaceId,
            ),
          );
          return renamed;
        },
      );
    } else {
      updated = await this.attachmentsRepo.renameAttachment(
        attachmentId,
        newFilename,
        attachment.fileId ?? undefined,
      );
    }

    if (!ranPostCommitHook) {
      await this.invalidateAttachmentCache(
        attachment.itemId,
        userId,
        effectiveSpaceId,
      );
    }

    return { attachment: updated, oldFilename, newFilename };
  }

  async batchRenameAttachments(
    userId: string,
    dto: BatchRenameAttachmentsDto,
    spaceId?: string,
  ): Promise<{
    renamedCount: number;
    results: Array<{
      attachmentId: string;
      itemId: string;
      oldFilename: string;
      newFilename: string;
    }>;
  }> {
    const pattern = dto.pattern || DEFAULT_RENAME_PATTERN;
    const validSpaceId = normalizeSpaceId(spaceId);
    const whereClause: Prisma.AttachmentWhereInput = {
      deletedAt: null,
      item: { spaceId: validSpaceId || userId, deletedAt: null },
    };

    if (dto.attachmentIds && dto.attachmentIds.length > 0) {
      whereClause.id = { in: dto.attachmentIds };
    } else if (dto.itemIds && dto.itemIds.length > 0) {
      whereClause.itemId = { in: dto.itemIds };
    } else {
      throw new BadRequestException(
        'Either itemIds or attachmentIds must be provided',
      );
    }

    interface RenameAttachmentRecord {
      id: string;
      itemId: string;
      filename?: string | null;
      fileId?: string | null;
      item?: Parameters<typeof formatAttachmentFilename>[1] & {
        spaceId?: string | null;
      };
    }
    const attachments = (await this.attachmentsRepo.findMany(whereClause, {
      item: {
        include: {
          contributors: {
            orderBy: { orderIndex: 'asc' },
          },
        },
      },
    })) as RenameAttachmentRecord[];

    const results: Array<{
      attachmentId: string;
      itemId: string;
      oldFilename: string;
      newFilename: string;
    }> = [];

    const verifiedItemIds = new Set<string>();
    const invalidItemIds = new Set<string>();
    const uniqueAttachmentItemIds = Array.from(
      new Set(attachments.map((att) => att.itemId).filter(Boolean)),
    );
    await Promise.all(
      uniqueAttachmentItemIds.map(async (candidateItemId) => {
        try {
          await this.assertItemExists(userId, candidateItemId, spaceId);
          verifiedItemIds.add(candidateItemId);
        } catch (err: unknown) {
          invalidItemIds.add(candidateItemId);
          const message = getErrorMessage(err, 'Unknown error');
          this.logger.warn(
            `Failed to verify item ${candidateItemId} for batch attachment rename: ${message}`,
          );
        }
      }),
    );

    const updatesToPersist: Array<{
      id: string;
      itemId: string;
      spaceId?: string;
      filename: string;
      fileId?: string;
    }> = [];

    for (const attachment of attachments) {
      try {
        if (invalidItemIds.has(attachment.itemId)) {
          continue;
        }
        const oldFilename = attachment.filename || 'document.pdf';
        const newFilename = formatAttachmentFilename(
          pattern,
          attachment.item || {},
          oldFilename,
        );

        if (oldFilename !== newFilename) {
          updatesToPersist.push({
            id: attachment.id,
            itemId: attachment.itemId,
            spaceId: spaceId || attachment.item?.spaceId || undefined,
            filename: newFilename,
            fileId: attachment.fileId ?? undefined,
          });
        }

        results.push({
          attachmentId: attachment.id,
          itemId: attachment.itemId,
          oldFilename,
          newFilename,
        });
      } catch (err: unknown) {
        const message = getErrorMessage(err, 'Unknown error');
        this.logger.warn(
          `Failed to rename attachment ${attachment.id}: ${message}`,
        );
      }
    }

    if (updatesToPersist.length > 0) {
      const uniqueRenamedItemIds = new Map<string, string | undefined>();
      for (const u of updatesToPersist) {
        uniqueRenamedItemIds.set(u.itemId, u.spaceId);
      }
      const invalidateRenamedItems = async () => {
        await Promise.all(
          Array.from(uniqueRenamedItemIds.entries()).map(
            ([renamedItemId, itemSpaceId]) =>
              this.invalidateAttachmentCache(
                renamedItemId,
                userId,
                itemSpaceId,
              ),
          ),
        );
      };
      let ranPostCommitHook = false;
      if (typeof this.libraryTx?.executeInTransaction === 'function') {
        await this.libraryTx.executeInTransaction(
          async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
            ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
            await this.attachmentsRepo.batchRename(updatesToPersist, tx);
            const eventScope = { userId, spaceId: validSpaceId };
            const changeEntries = updatesToPersist.map((u) => ({
              userId,
              spaceId: u.spaceId || validSpaceId,
              entityType: 'Attachment',
              entityId: u.id,
              action: 'update' as const,
              version: 1,
              data: {
                id: u.id,
                itemId: u.itemId,
                filename: u.filename,
              },
            }));

            if (helpers.appendChangesBatch) {
              await helpers.appendChangesBatch(changeEntries);
            } else {
              for (const u of updatesToPersist) {
                const scope = {
                  userId,
                  spaceId: u.spaceId || validSpaceId,
                };
                await helpers.appendChange(scope, {
                  entityType: 'Attachment',
                  entityId: u.id,
                  action: 'update',
                  version: 1,
                  data: {
                    id: u.id,
                    itemId: u.itemId,
                    filename: u.filename,
                  },
                });
              }
            }

            const uniqueItems = Array.from(
              new Set(updatesToPersist.map((u) => u.itemId)),
            );
            const outboxEvents = [
              ...updatesToPersist.map((u) => ({
                userId,
                spaceId: u.spaceId || validSpaceId,
                aggregateId: u.id,
                eventType: LIBRARY_EVENT_TYPES.ATTACHMENT_UPDATED,
                payload: {
                  id: u.id,
                  itemId: u.itemId,
                  filename: u.filename,
                },
              })),
              ...uniqueItems.map((itemId) => ({
                userId,
                spaceId: validSpaceId,
                aggregateId: itemId,
                eventType: LIBRARY_EVENT_TYPES.ITEM_UPDATED,
                payload: { id: itemId },
              })),
            ];

            if (helpers.publishOutboxBatch) {
              await helpers.publishOutboxBatch(outboxEvents);
            } else {
              for (const u of updatesToPersist) {
                const scope = {
                  userId,
                  spaceId: u.spaceId || validSpaceId,
                };
                await helpers.publishOutbox(
                  scope,
                  u.id,
                  LIBRARY_EVENT_TYPES.ATTACHMENT_UPDATED,
                  {
                    id: u.id,
                    itemId: u.itemId,
                    filename: u.filename,
                  },
                );
              }
              for (const itemId of uniqueItems) {
                await helpers.publishOutbox(
                  eventScope,
                  itemId,
                  LIBRARY_EVENT_TYPES.ITEM_UPDATED,
                  { id: itemId },
                );
              }
            }
            helpers?.onAfterCommit?.(invalidateRenamedItems);
          },
        );
      } else {
        await this.attachmentsRepo.batchRename(updatesToPersist);
      }

      if (!ranPostCommitHook) {
        await invalidateRenamedItems();
      }
    }

    return {
      renamedCount: updatesToPersist.length,
      results,
    };
  }
}

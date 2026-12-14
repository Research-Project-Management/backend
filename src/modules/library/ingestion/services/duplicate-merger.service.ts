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
  TransactionHelpers,
  LIBRARY_EVENT_TYPES,
  CATALOG_FACADE,
  ICatalogFacade,
  ITEM_CACHE_INVALIDATOR,
  IItemCacheInvalidator,
  EXTRACTION_FACADE,
  IExtractionFacade,
  normalizeProjectSpaceId,
  resolveSpaceId,
  deriveFirstAuthor,
  UNIT_OF_WORK,
  IUnitOfWork,
  ItemsMapper,
} from '@/modules/library/core';
import { IngestionRepository } from '@/modules/library/ingestion/repositories/ingestion.repository';
import { MergeDuplicatesDto } from '@/modules/library/ingestion/dto/curation.dto';
import { PrismaMergeAuditTrail } from '@/modules/library/ingestion/types/ingestion.types';
import { UserId, ProjectId } from '@/modules/library/core';
import { asMetaObject } from '@/modules/library/ingestion/domain/duplicate-clustering.domain';
import { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';

import {
  ContributorShape,
  SYSTEM_RESERVED_MERGE_KEYS,
  TOP_LEVEL_ITEM_COLUMNS,
  IDENTIFIER_META_KEYS,
  RETRACTION_SURVIVAL_KEYS,
  buildMergeAuditTrail,
} from '@/modules/library/ingestion/specifications/duplicate-merge.domain';
import {
  DuplicateMergeStepContext,
  rewireMergedItemRelations,
  consolidateUserPublications,
  syncMergedIdentifiersInTx,
  applyMergedUpdatesAndClearDuplicateCitationKeyCollision,
  invalidateMergedItemsCache,
  executeDuplicateMergePipeline,
  recordMergedAssetSyncEventsInTx,
  softDeleteDuplicatesAndRecordOutboxInTx,
  updateAndReloadMergedPrimaryInTx,
} from '@/modules/library/ingestion/repositories/duplicate-merge.repository';
import { RetractionBloomFilter } from '@/modules/library/ingestion/domain/metadata-validation.policy';
import {
  getErrorMessage,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

export type { ContributorShape };
export {
  SYSTEM_RESERVED_MERGE_KEYS,
  TOP_LEVEL_ITEM_COLUMNS,
  IDENTIFIER_META_KEYS,
  RETRACTION_SURVIVAL_KEYS,
};

@Injectable()
export class DuplicateMergerService {
  private readonly logger = new Logger(DuplicateMergerService.name);

  constructor(
    @Optional() @Inject(UNIT_OF_WORK) private readonly libraryTx: IUnitOfWork,
    @Optional()
    @Inject(CATALOG_FACADE)
    private readonly catalogFacade?: ICatalogFacade,
    @Optional()
    @Inject(EXTRACTION_FACADE)
    private readonly extractionFacade?: IExtractionFacade,
    @Optional()
    private readonly ingestionRepo?: IngestionRepository,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional()
    private readonly cache?: RedisCacheService,
    @Optional()
    @Inject(ITEM_CACHE_INVALIDATOR)
    private readonly cacheCoordinator?: IItemCacheInvalidator,
  ) {}

  async mergeDuplicates(
    userId: UserId | string,
    dto: MergeDuplicatesDto,
    projectId?: ProjectId | string,
  ) {
    if (!dto.primaryItemId) {
      throw new BadRequestException('primaryItemId is required');
    }
    if (!dto.duplicateItemIds || dto.duplicateItemIds.length === 0) {
      throw new BadRequestException('duplicateItemIds must not be empty');
    }

    const uniqueDupIds = Array.from(new Set(dto.duplicateItemIds));
    if (uniqueDupIds.includes(dto.primaryItemId)) {
      throw new BadRequestException(
        'primaryItemId cannot be included in duplicateItemIds',
      );
    }

    if (dto.fieldSelections) {
      for (const [field, val] of Object.entries(dto.fieldSelections)) {
        if (SYSTEM_RESERVED_MERGE_KEYS.has(field)) {
          throw new BadRequestException(
            `Field "${field}" is a system-reserved key and is not allowed in merge fieldSelections`,
          );
        }
        if (
          field === 'extraFields' &&
          val &&
          typeof val === 'object' &&
          !Array.isArray(val)
        ) {
          for (const efKey of Object.keys(val)) {
            if (SYSTEM_RESERVED_MERGE_KEYS.has(efKey)) {
              throw new BadRequestException(
                `Field "${efKey}" is a system-reserved key and is not allowed in merge fieldSelections`,
              );
            }
          }
        }
      }
    }

    const effectiveProjectId = normalizeProjectSpaceId(
      projectId || dto.spaceId,
    );
    const allItemIds = [dto.primaryItemId, ...uniqueDupIds];
    const items = this.catalogFacade
      ? await this.catalogFacade.findByIds(
          userId,
          allItemIds,
          effectiveProjectId,
        )
      : [];

    if (items.length !== allItemIds.length) {
      throw new NotFoundException(
        'One or more items do not exist, are already deleted, or belong to another user',
      );
    }

    for (const item of items) {
      if ('projectId' in item) {
        const itemProjectId = normalizeProjectSpaceId(
          (item as { projectId?: string | null }).projectId,
        );
        if (itemProjectId !== effectiveProjectId) {
          throw new BadRequestException(
            'Cannot merge items across different library scopes (Personal vs Project or different Projects)',
          );
        }
      }
    }

    const primary = items.find((it) => it.id === dto.primaryItemId)!;
    const duplicates = items.filter((it) => it.id !== dto.primaryItemId);

    const selectedTargetType =
      typeof dto.fieldSelections?.itemType === 'string' &&
      dto.fieldSelections.itemType.trim().length > 0
        ? dto.fieldSelections.itemType.trim()
        : undefined;
    const effectiveMergedItemType =
      selectedTargetType ||
      primary.itemType ||
      primary.type ||
      'journalArticle';

    const offloadedFileIdsToDelete: string[] = [];
    const reassignedOrphanFileIds: string[] = [];
    let postCommitRegistered = false;

    const txResult = await this.libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        const now = new Date();

        const lockKeys = Array.from(
          new Set(
            [primary.id, ...uniqueDupIds].map((lockTargetId) =>
              BigInt(
                (RetractionBloomFilter.fnv1a(lockTargetId) | 0) & 0x7fffffff,
              ),
            ),
          ),
        ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        if (lockKeys.length > 0 && typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(k) FROM unnest(ARRAY[${Prisma.join(lockKeys)}]::bigint[]) AS k`;
        }

        let activePrimary = primary;
        let activeDuplicates = duplicates;
        let activeDupIds = uniqueDupIds;
        if (typeof tx.libraryItem?.findMany === 'function') {
          const freshRows = await tx.libraryItem.findMany({
            where: {
              id: { in: allItemIds },
              deletedAt: null,
            },
          });
          const freshMap = new Map(freshRows.map((row) => [row.id, row]));
          const freshPrimaryRow = freshMap.get(primary.id);
          if (!freshPrimaryRow) {
            throw new NotFoundException(
              'Primary item was concurrently deleted or merged',
            );
          }
          activePrimary = { ...primary, ...freshPrimaryRow };
          activeDuplicates = duplicates
            .filter((dup) => freshMap.has(dup.id))
            .map((dup) => ({ ...dup, ...freshMap.get(dup.id) }));
          activeDupIds = activeDuplicates.map((dup) => dup.id);
          if (activeDupIds.length === 0) {
            throw new NotFoundException(
              'Duplicate items were already merged or deleted concurrently',
            );
          }
        }

        const eventScope = { userId, projectId: effectiveProjectId };

        const [rawInitialNotes, rawInitialAttachments] = await Promise.all([
          tx.libraryNote?.findMany?.({
            where: { itemId: { in: activeDupIds } },
            select: { id: true, itemId: true },
          }),
          tx.attachment?.findMany?.({
            where: { itemId: { in: activeDupIds } },
            select: { id: true, itemId: true, attachmentType: true },
          }),
        ]);
        const initialNotes = (rawInitialNotes || []).filter(
          (n): n is { id: string; itemId: string } =>
            typeof n.itemId === 'string',
        );
        const initialAttachments = rawInitialAttachments || [];

        if (this.extractionFacade?.reassignContentToItem) {
          const orphaned = await this.extractionFacade.reassignContentToItem(
            activeDupIds,
            activePrimary.id,
            tx,
          );
          if (Array.isArray(orphaned) && orphaned.length > 0) {
            reassignedOrphanFileIds.push(...orphaned);
          }
        }

        if (this.catalogFacade) {
          await this.catalogFacade.mergeItems(
            tx,
            activeDupIds,
            activePrimary.id,
          );
        }

        await recordMergedAssetSyncEventsInTx({
          tx,
          helpers,
          eventScope: { userId: String(userId), projectId: effectiveProjectId },
          initialNotes,
          initialAttachments,
        });

        await Promise.all([
          rewireMergedItemRelations(tx, activePrimary.id, activeDupIds),
          consolidateUserPublications(tx, activePrimary.id, activeDupIds),
        ]);

        const primaryMeta = { ...asMetaObject(activePrimary.metadata) };
        delete primaryMeta.extraFields;
        delete primaryMeta.metadata;
        const rawSelections = dto.fieldSelections || {};
        const {
          authors: _selectedAuthors,
          creators: _selectedCreators,
          contributors: _selectedContributors,
          extraFields: selectedExtraFields,
          metadata: _selectedMetadata,
          ...topScalarSelections
        } = rawSelections;
        const unpackedExtraSelections: Record<string, unknown> = {};
        if (isRecord(selectedExtraFields)) {
          for (const [efKey, efVal] of Object.entries(selectedExtraFields)) {
            if (
              !SYSTEM_RESERVED_MERGE_KEYS.has(efKey) &&
              efKey !== 'extraFields' &&
              efKey !== 'metadata' &&
              efKey !== 'authors' &&
              efKey !== 'creators' &&
              efKey !== 'contributors'
            ) {
              unpackedExtraSelections[efKey] = efVal;
            }
          }
        }
        const scalarSelections: Record<string, unknown> = {
          ...unpackedExtraSelections,
          ...topScalarSelections,
        };
        delete scalarSelections.extraFields;
        delete scalarSelections.metadata;
        const backfillFields: Record<string, unknown> = {};

        const pipelineCtx: DuplicateMergeStepContext = {
          tx,
          primary: activePrimary,
          duplicates: activeDuplicates,
          uniqueDupIds: activeDupIds,
          rawSelections,
          scalarSelections,
          primaryMeta,
          backfillFields,
          offloadedFileIdsToDelete,
          now,
        };
        await executeDuplicateMergePipeline(pipelineCtx);

        const syncedWithIds =
          Array.isArray(pipelineCtx.syncedContributors) &&
          pipelineCtx.syncedContributors.length > 0 &&
          isRecord(pipelineCtx.syncedContributors[0]) &&
          typeof pipelineCtx.syncedContributors[0].id === 'string'
            ? pipelineCtx.syncedContributors
            : null;
        const dbContributors =
          !syncedWithIds && typeof tx.contributor?.findMany === 'function'
            ? await tx.contributor.findMany({
                where: { itemId: primary.id },
                orderBy: { orderIndex: 'asc' },
              })
            : null;
        const rawPrimaryContribs = Reflect.get(primary, 'contributors');
        const fallbackPrimaryContribs = Array.isArray(rawPrimaryContribs)
          ? rawPrimaryContribs.filter(isRecord)
          : undefined;
        const primaryContributors =
          syncedWithIds ??
          (Array.isArray(dbContributors) && dbContributors.length > 0
            ? dbContributors
            : null) ??
          (Array.isArray(pipelineCtx.syncedContributors) &&
          pipelineCtx.syncedContributors.length > 0
            ? pipelineCtx.syncedContributors
            : null) ??
          (backfillFields.firstAuthor === null
            ? []
            : fallbackPrimaryContribs) ??
          [];

        if (
          Array.isArray(primaryContributors) &&
          primaryContributors.length > 0 &&
          typeof tx.userPublication?.findMany === 'function' &&
          typeof tx.userPublication?.update === 'function'
        ) {
          const userPubs = await tx.userPublication.findMany({
            where: { itemId: primary.id },
          });
          for (const pub of userPubs) {
            const hasValidLink = primaryContributors.some(
              (c) =>
                isRecord(c) && getStringField(c, 'id') === pub.contributorId,
            );
            if (!hasValidLink) {
              const firstContrib = primaryContributors[0];
              const defaultContribId = isRecord(firstContrib)
                ? getStringField(firstContrib, 'id')
                : undefined;
              if (defaultContribId) {
                await tx.userPublication.update({
                  where: {
                    userId_itemId: {
                      userId: pub.userId,
                      itemId: pub.itemId,
                    },
                  },
                  data: { contributorId: defaultContribId },
                });
              }
            }
          }
        }

        const derivedFirstAuthor =
          Array.isArray(primaryContributors) &&
          primaryContributors.length === 0 &&
          backfillFields.firstAuthor === null
            ? null
            : deriveFirstAuthor({
                contributors: primaryContributors,
                creators: Array.isArray(primaryMeta.creators)
                  ? primaryMeta.creators.filter(isRecord)
                  : undefined,
                authors: Array.isArray(primaryMeta.authors)
                  ? primaryMeta.authors.filter(
                      (a): a is string | Record<string, unknown> =>
                        typeof a === 'string' || isRecord(a),
                    )
                  : undefined,
                itemType: effectiveMergedItemType,
              });

        const needNoteRecount =
          !this.catalogFacade && typeof tx.libraryNote?.count === 'function';
        const needAttachmentRecount =
          !this.extractionFacade?.reassignContentToItem &&
          typeof tx.attachment?.count === 'function';
        const [noteCount, attachmentCount] =
          needNoteRecount || needAttachmentRecount
            ? await Promise.all([
                needNoteRecount
                  ? tx.libraryNote.count({
                      where: { itemId: primary.id, deletedAt: null },
                    })
                  : Promise.resolve(undefined),
                needAttachmentRecount
                  ? tx.attachment.count({
                      where: { itemId: primary.id, deletedAt: null },
                    })
                  : Promise.resolve(undefined),
              ])
            : [undefined, undefined];

        const { topLevelData } =
          await applyMergedUpdatesAndClearDuplicateCitationKeyCollision({
            tx,
            primary: activePrimary,
            duplicates: activeDuplicates,
            effectiveMergedItemType,
            derivedFirstAuthor,
            finalContributors: primaryContributors,
            noteCount,
            attachmentCount,
            backfillFields,
            scalarSelections,
            primaryMeta,
          });

        const explicitlyClearedFields = new Set<string>(
          Object.entries(scalarSelections)
            .filter(
              ([, v]) =>
                v === null || (typeof v === 'string' && v.trim() === ''),
            )
            .map(([k]) => k),
        );

        await syncMergedIdentifiersInTx({
          tx,
          primaryId: activePrimary.id,
          uniqueDupIds: activeDupIds,
          primaryMeta,
          topLevelData,
          primaryDoi: activePrimary.doi,
          explicitlyClearedFields,
        });

        const { updatedPrimary, reloadedPrimary } =
          await updateAndReloadMergedPrimaryInTx({
            tx,
            primaryId: activePrimary.id,
            userId: String(userId),
            topLevelData,
            primaryMeta,
          });

        await helpers.publishOutbox(
          eventScope,
          activePrimary.id,
          LIBRARY_EVENT_TYPES.ITEM_MERGED,
          {
            primaryItemId: activePrimary.id,
            duplicateItemIds: activeDupIds,
            mergedCount: activeDuplicates.length,
            mergedAt: now.toISOString(),
            projectId: effectiveProjectId,
          },
        );

        await softDeleteDuplicatesAndRecordOutboxInTx({
          tx,
          helpers,
          eventScope: { userId: String(userId), projectId: effectiveProjectId },
          primaryId: activePrimary.id,
          duplicates: activeDuplicates,
          userId: String(userId),
          effectiveProjectId,
          now,
        });

        if (this.ingestionRepo) {
          try {
            await this.ingestionRepo.resolveReviewCasesForItems(allItemIds, tx);
          } catch (err: unknown) {
            this.logger.warn(
              `Could not resolve ingestion review cases: ${getErrorMessage(err)}`,
            );
          }
        }

        const finalPrimary = reloadedPrimary ?? updatedPrimary;
        const domainPrimary = ItemsMapper.stripPersonalOverlayForSharedScope(
          ItemsMapper.toDomain(finalPrimary, String(userId)),
          effectiveProjectId,
        );
        await helpers.appendChange(eventScope, {
          entityType: 'Item',
          entityId: activePrimary.id,
          action: 'update',
          version: updatedPrimary.version,
          data: domainPrimary,
        });
        const audit: PrismaMergeAuditTrail = buildMergeAuditTrail({
          primary: activePrimary,
          duplicates: activeDuplicates,
          uniqueDupIds: activeDupIds,
          finalPrimary,
          primaryMeta,
          backfillFields,
          now,
        });

        if (helpers?.onAfterCommit) {
          postCommitRegistered = true;
          helpers.onAfterCommit(() =>
            invalidateMergedItemsCache({
              cache: this.cache,
              cacheCoordinator: this.cacheCoordinator,
              catalogFacade: this.catalogFacade,
              logger: this.logger,
              primaryId: activePrimary.id,
              uniqueDupIds: activeDupIds,
              userId: String(userId),
              effectiveProjectId,
            }),
          );
        }

        return {
          primaryItem: domainPrimary,
          mergedCount: activeDuplicates.length,
          softDeletedItemIds: activeDupIds,
          audit,
        };
      },
    );

    if (!postCommitRegistered) {
      await invalidateMergedItemsCache({
        cache: this.cache,
        cacheCoordinator: this.cacheCoordinator,
        catalogFacade: this.catalogFacade,
        logger: this.logger,
        primaryId: txResult.primaryItem.id,
        uniqueDupIds: txResult.softDeletedItemIds,
        userId: String(userId),
        effectiveProjectId,
      });
    }

    const filesToCleanup = Array.from(
      new Set([...reassignedOrphanFileIds, ...offloadedFileIdsToDelete]),
    );
    if (filesToCleanup.length > 0) {
      const targetSpaceId = resolveSpaceId({
        userId: String(userId),
        projectId: effectiveProjectId,
      });
      if (this.extractionFacade?.cleanupOrphanedFiles) {
        await this.extractionFacade.cleanupOrphanedFiles(filesToCleanup, {
          spaceId: targetSpaceId,
        });
      } else if (this.filesPort?.deleteFile) {
        for (const fid of filesToCleanup) {
          try {
            await this.filesPort.deleteFile(fid, { spaceId: targetSpaceId });
          } catch (delErr: unknown) {
            const msg =
              delErr instanceof Error ? delErr.message : String(delErr);
            this.logger.warn(
              `Failed to delete duplicate attachment file ${fid} on item merge: ${msg}`,
            );
          }
        }
      }
    }

    return txResult;
  }

  async mergeDuplicatesBatch(
    userId: UserId | string,
    merges: MergeDuplicatesDto[],
    projectId?: ProjectId | string,
  ) {
    if (!Array.isArray(merges) || merges.length === 0) {
      throw new BadRequestException(
        'merges must contain at least one merge group',
      );
    }
    const results: Array<{
      primaryItem: unknown;
      mergedCount: number;
      softDeletedItemIds: string[];
    }> = [];
    const failedGroups: Array<{ primaryItemId: string; error: string }> = [];
    for (const dto of merges.slice(0, 50)) {
      try {
        const res = await this.mergeDuplicates(userId, dto, projectId);
        results.push({
          primaryItem: res.primaryItem,
          mergedCount: res.mergedCount,
          softDeletedItemIds: res.softDeletedItemIds,
        });
      } catch (err: unknown) {
        failedGroups.push({
          primaryItemId: dto.primaryItemId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const mergedGroupCount = results.length;
    const totalMergedItems = results.reduce((sum, r) => sum + r.mergedCount, 0);
    return {
      success: failedGroups.length === 0,
      mergedGroupCount,
      mergedGroups: mergedGroupCount,
      totalMergedItems,
      mergedItems: totalMergedItems,
      results,
      failedGroups,
    };
  }
}

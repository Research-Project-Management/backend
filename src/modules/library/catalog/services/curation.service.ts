import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { ItemCacheCoordinator } from './item-cache.service';
import { ItemQueryService } from './item-query.service';
import { QueryRepository } from '@/modules/library/catalog/repositories/query.repository';
import { CommandRepository } from '@/modules/library/catalog/repositories/command.repository';
import {
  CreateItemData,
  BibliographicReference,
  ItemDetail,
} from '@/modules/library/core/types/bibliographic.types';
import {
  LIBRARY_EVENT_TYPES,
  LIBRARY_REDIS_KEYS,
  UNIT_OF_WORK,
  IUnitOfWork,
  buildItemCreatedOutboxPayload,
  normalizeSpaceId,
  resolveSpaceId,
  ItemsMapper,
} from '@/modules/library/core';
import {
  ImportSourceItem,
  buildImportItemPayload,
} from '@/modules/library/catalog/mappers/creator-tag.mapper';
import { executeEmptyTrashInTx } from '../repositories/command-bulk.repository';
import {
  asRecord,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import { toInputJsonValue } from '../mappers/prisma-json.mapper';

interface CslItemData {
  id?: string;
  title?: string;
  author?: Array<{ literal?: string; given?: string; family?: string }>;
  issued?: { 'date-parts'?: Array<Array<number | string>> };
  'container-title'?: string;
  journal?: string;
  volume?: string | number;
  issue?: string | number;
  page?: string | number;
  DOI?: string;
  URL?: string;
}

interface CitationJsInstance {
  data?: CslItemData[];
}

type CitationJsConstructor = new (raw: string) => CitationJsInstance;

let cachedCite: CitationJsConstructor | null | undefined = null;

function isCitationJsConstructor(v: unknown): v is CitationJsConstructor {
  return typeof v === 'function';
}

function getCite(): CitationJsConstructor | undefined {
  if (cachedCite === null) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod: unknown = require('@citation-js/core');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('@citation-js/plugin-bibtex');
      const citeExport = isRecord(mod) ? mod.Cite : undefined;
      cachedCite = isCitationJsConstructor(citeExport) ? citeExport : undefined;
    } catch {
      cachedCite = undefined;
    }
  }
  return cachedCite ?? undefined;
}

/**
 * ItemCurationService — Dedicated Domain Service for Item Curation, Scholarly Enrichment,
 * Cross-Project Imports, Attachment Processing Status, and Metadata Source Provenance.
 */
@Injectable()
export class ItemCurationService {
  private readonly cacheCoordinator: ItemCacheCoordinator;

  constructor(
    private readonly queryRepo: QueryRepository,
    private readonly command: CommandRepository,
    @Optional() @Inject(UNIT_OF_WORK) private readonly libraryTx: IUnitOfWork,
    @Optional()
    @Inject(RedisCacheService)
    private readonly cache?: RedisCacheService,
    @Optional() private readonly itemQueryService?: ItemQueryService,
    @Optional()
    @Inject(ItemCacheCoordinator)
    cacheCoordinator?: ItemCacheCoordinator,
  ) {
    this.cacheCoordinator =
      cacheCoordinator ?? new ItemCacheCoordinator(this.cache);
  }

  /**
   * Parses raw unformatted citation strings or multi-line bibliographies into structured references.
   */
  parseCitations(rawCitations: string): Promise<BibliographicReference[]> {
    if (
      !rawCitations ||
      typeof rawCitations !== 'string' ||
      !rawCitations.trim()
    ) {
      return Promise.resolve([]);
    }

    try {
      const Cite = getCite();
      if (!Cite) return Promise.resolve([]);

      const cite = new Cite(rawCitations);
      const data = cite.data || [];
      return Promise.resolve(
        data.map((csl: CslItemData, index: number) => ({
          id: csl.id || `cite-${index + 1}`,
          rawCitation: rawCitations,
          title: csl.title || 'Untitled',
          authors: (csl.author || [])
            .map(
              (author: {
                literal?: string;
                given?: string;
                family?: string;
              }) => {
                if (author.literal) return author.literal.trim();
                if (author.given && author.family)
                  return `${author.given} ${author.family}`.trim();
                return (author.family || author.given || '').trim();
              },
            )
            .filter(Boolean),
          year:
            csl.issued?.['date-parts']?.[0]?.[0] != null
              ? Number(csl.issued['date-parts'][0][0])
              : undefined,
          journal: csl['container-title'] || csl.journal || undefined,
          volume: csl.volume ? String(csl.volume) : undefined,
          issue: csl.issue ? String(csl.issue) : undefined,
          pages: csl.page ? String(csl.page) : undefined,
          doi: csl.DOI || undefined,
          url: csl.URL || undefined,
        })),
      );
    } catch {
      return Promise.resolve([]);
    }
  }

  /**
   * Imports existing library items into a specific user project library.
   * Performs batch duplicate detection and transactional item duplication.
   */
  async importItemsToProject(
    userId: string,
    projectId: string,
    itemIds: string[],
  ): Promise<{ success: boolean; importedCount: number }> {
    const uniqueItemIds = Array.from(new Set(itemIds)).slice(0, 100);
    if (uniqueItemIds.length === 0) {
      return { success: true, importedCount: 0 };
    }

    const [project, perms] = await Promise.all([
      this.queryRepo.findProjectWithMembers(projectId),
      this.itemQueryService
        ? this.itemQueryService.getPermissions(userId, projectId)
        : Promise.resolve(null),
    ]);

    if (!project) {
      throw new NotFoundException(`Project ${projectId} not found`);
    }

    const isMember =
      project.createdById === userId ||
      project.members.some(
        (member: { userId: string }) => member.userId === userId,
      );

    if (!isMember) {
      throw new ForbiddenException(
        'You do not have permission to import items to this project',
      );
    }

    if (perms && !perms.permissions.canImport) {
      throw new ForbiddenException(
        'You do not have permission to import items to this project',
      );
    }

    const sourceItems = await this.queryRepo.findManyByIdsWithFullDetails(
      userId,
      uniqueItemIds,
    );
    let importedCount = 0;

    // Batch query to detect duplicates in one go, avoiding N+1 queries.
    let existingDois = new Set<string>();
    let existingCitationKeys = new Set<string>();
    let existingTitles = new Set<string>();

    if (sourceItems.length > 0) {
      const existingItems = await this.queryRepo.findDuplicatesInProject(
        projectId,
        sourceItems.map((item) => ({
          doi: item.doi,
          citationKey: item.citationKey,
          title: item.title,
        })),
      );
      existingDois = new Set(
        existingItems
          .map((entry) => entry.doi?.trim().toLowerCase())
          .filter((doi): doi is string => Boolean(doi)),
      );
      existingCitationKeys = new Set(
        existingItems
          .map((entry) => entry.citationKey?.trim().toLowerCase())
          .filter((key): key is string => Boolean(key)),
      );
      existingTitles = new Set(
        existingItems
          .map((entry) => entry.title?.trim().toLowerCase())
          .filter((title): title is string => Boolean(title)),
      );
    }

    const candidatesToImport: Array<{
      source: ImportSourceItem;
      createData: CreateItemData;
    }> = [];

    for (const source of sourceItems) {
      const isDuplicate =
        Boolean(
          source.doi && existingDois.has(source.doi.trim().toLowerCase()),
        ) ||
        Boolean(
          source.title && existingTitles.has(source.title.trim().toLowerCase()),
        );

      if (isDuplicate) {
        continue;
      }

      const createData = buildImportItemPayload(source, userId, projectId);
      candidatesToImport.push({ source, createData });

      if (source.doi?.trim()) {
        existingDois.add(source.doi.trim().toLowerCase());
      }
      if (createData.citationKey?.trim()) {
        existingCitationKeys.add(createData.citationKey.trim().toLowerCase());
      }
      if (source.title?.trim()) {
        existingTitles.add(source.title.trim().toLowerCase());
      }
    }

    let ranPostCommitHook = false;
    if (candidatesToImport.length > 0) {
      await this.libraryTx.executeInTransaction(async (tx, helpers) => {
        ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
        const changeEntries: Array<{
          entityType: 'Item';
          entityId: string;
          action: 'create';
          version: number;
          data: unknown;
        }> = [];
        const outboxEvents: Array<{
          aggregateId: string;
          eventType: string;
          payload: unknown;
        }> = [];

        for (const { createData } of candidatesToImport) {
          const item = await this.command.create(
            userId,
            createData,
            tx,
            projectId,
          );

          const domainItem = ItemsMapper.toDomain(item);
          const sharedDomainItem = this.stripPersonalOverlayForSharedScope(
            domainItem,
            projectId,
          );
          changeEntries.push({
            entityType: 'Item',
            entityId: item.id,
            action: 'create',
            version: item.version,
            data: sharedDomainItem,
          });

          const payload = buildItemCreatedOutboxPayload({
            itemId: item.id,
            userId,
            projectId,
            title: item.title,
            source: 'external_sync',
            doi: item.doi,
          });

          outboxEvents.push({
            aggregateId: item.id,
            eventType: LIBRARY_EVENT_TYPES.ITEM_CREATED,
            payload,
          });

          importedCount++;
        }

        if (helpers.appendChangesBatch) {
          await helpers.appendChangesBatch(
            { userId, spaceId: projectId },
            changeEntries,
          );
        } else {
          for (const entry of changeEntries) {
            await helpers.appendChange({ userId, spaceId: projectId }, entry);
          }
        }

        if (helpers.publishOutboxBatch) {
          await helpers.publishOutboxBatch(
            { userId, spaceId: projectId },
            outboxEvents,
          );
        } else {
          for (const ev of outboxEvents) {
            await helpers.publishOutbox(
              { userId, spaceId: projectId },
              ev.aggregateId,
              ev.eventType,
              ev.payload,
            );
          }
        }
        if (importedCount > 0) {
          helpers?.onAfterCommit?.(() =>
            this.cacheCoordinator.invalidateScopeListCache(userId, projectId),
          );
        }
      });
    }

    if (importedCount > 0 && !ranPostCommitHook) {
      await this.cacheCoordinator.invalidateScopeListCache(userId, projectId);
    }

    return { success: true, importedCount };
  }

  /**
   * Retrieves raw provenance metadata records for an item across all providers (arXiv, pdf_metadata, CrossRef).
   */
  async getMetadataSources(userId: string, itemId: string, projectId?: string) {
    const [item, sources] = await Promise.all([
      this.queryRepo.findById(userId, itemId, projectId),
      this.queryRepo.findMetadataSources(itemId),
    ]);
    if (!item) {
      throw new NotFoundException(`Item ${itemId} not found in library`);
    }
    return {
      itemId,
      count: sources.length,
      sources: sources.map((source) => ({
        id: source.id,
        sourceProvider: source.sourceProvider,
        sourceUri: source.sourceUri,
        format: source.format,
        fetchedAt: source.fetchedAt,
        createdAt: source.createdAt,
        rawPayload: source.rawPayload,
      })),
    };
  }

  private stripPersonalOverlayForSharedScope(
    item: ItemDetail | Record<string, unknown>,
    projectId?: string | null,
  ): ItemDetail | Record<string, unknown> {
    if (!projectId || !item || typeof item !== 'object') return item;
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

  /**
   * Fail-closed tenant check. When a scope is supplied the owner MUST be known
   * and match; an unknown owner is treated as out-of-scope (never as in-scope).
   */
  private isOwnedWithinScope(
    owner:
      | {
          spaceId?: string | null;
          createdById?: string | null;
          userId?: string | null;
          projectId?: string | null;
        }
      | null
      | undefined,
    scope?: { userId?: string; projectId?: string },
  ): boolean {
    if (!scope || (!scope.userId && !scope.projectId)) return false;
    if (!owner) return false;
    if (scope.projectId) {
      if (owner.projectId !== undefined)
        return owner.projectId === scope.projectId;
      return owner.spaceId === scope.projectId;
    }
    if (scope.userId) {
      if (owner.userId !== undefined)
        return owner.userId === scope.userId && !owner.projectId;
      return owner.spaceId === scope.userId;
    }
    return false;
  }

  async findAttachmentByFileId(
    fileId: string,
    scope?: { userId?: string; projectId?: string },
  ): Promise<{ id: string; itemId: string; metadata?: unknown } | null> {
    if (!fileId) return null;
    if (!scope || (!scope.userId && !scope.projectId)) return null;
    const result = await this.queryRepo.findAttachmentByFileId(
      fileId,
      undefined,
      scope,
    );
    if (!result) return null;
    if (!this.isOwnedWithinScope(result.item, scope)) return null;
    return { id: result.id, itemId: result.itemId, metadata: result.metadata };
  }

  async updateAttachmentProcessingStatus(
    attachmentId: string,
    status: string,
    metadataPatch?: Record<string, unknown>,
    scope?: { userId?: string; projectId?: string },
  ): Promise<void> {
    if (!attachmentId) return;
    const existing = await this.queryRepo.findAttachmentById(attachmentId);
    if (!existing) return;
    if (
      scope &&
      (scope.userId || scope.projectId) &&
      !this.isOwnedWithinScope(existing.item, scope)
    )
      return;

    const currentMeta = isRecord(existing.metadata) ? existing.metadata : {};

    await this.command.updateAttachmentProcessingStatus(
      attachmentId,
      status,
      currentMeta,
      metadataPatch,
    );

    if (existing.itemId && this.cacheCoordinator) {
      await this.cacheCoordinator.invalidateItemCache(
        existing.itemId,
        undefined,
        undefined,
        { skipScopeInvalidation: true },
      );
    } else if (existing.itemId && this.cache) {
      await this.cache.delPattern(
        LIBRARY_REDIS_KEYS.itemPattern(existing.itemId),
      );
    }
  }

  async updateItemAiMetadata(
    itemId: string,
    aiMetadataPatch: Record<string, unknown>,
    scope?: { userId?: string; projectId?: string },
  ): Promise<void> {
    if (!itemId) return;
    const existing = await this.queryRepo.findItemForAiMetadata(itemId);
    if (!existing) return;
    if (
      scope &&
      (scope.userId || scope.projectId) &&
      !this.isOwnedWithinScope(existing, scope)
    )
      return;

    const currentMeta = isRecord(existing.metadata) ? existing.metadata : {};

    const existingRec = asRecord(existing);
    const existingProjectId =
      getStringField(existingRec, 'projectId') ??
      (existing.spaceId !== existing.createdById ? existing.spaceId : null);
    const existingUserId =
      getStringField(existingRec, 'userId') ??
      existing.createdById ??
      existing.spaceId;
    const validProjectId = normalizeSpaceId(existingProjectId);
    const mergedMetadata = toInputJsonValue({
      ...currentMeta,
      ...aiMetadataPatch,
    });

    const invalidateUpdatedItemCache = async () => {
      if (this.cacheCoordinator && existingUserId) {
        await this.cacheCoordinator.invalidateForWrite({
          userId: existingUserId,
          projectId: validProjectId,
          itemIds: [itemId],
        });
      } else if (this.cacheCoordinator) {
        await this.cacheCoordinator.invalidateItemCache(
          itemId,
          existingUserId,
          validProjectId,
        );
      } else if (this.cache) {
        await this.cache.delPattern(LIBRARY_REDIS_KEYS.itemPattern(itemId));
      }
    };

    let ranPostCommitHook = false;
    if (this.libraryTx && existingUserId) {
      await this.libraryTx.executeInTransaction(async (tx, helpers) => {
        ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
        const updated = await this.command.applyItemAiMetadataUpdate({
          itemId,
          mergedMetadata,
          tx,
        });
        const mergedUpdated = {
          ...existing,
          ...(updated ?? {}),
          metadata: updated?.metadata ?? mergedMetadata,
        };
        const domainUpdated = ItemsMapper.toDomain(mergedUpdated);
        const sharedDomainUpdated = this.stripPersonalOverlayForSharedScope(
          domainUpdated,
          validProjectId,
        );
        const eventScope = {
          userId: existingUserId,
          projectId: validProjectId,
        };
        await helpers.appendChange(eventScope, {
          entityType: 'Item',
          entityId: itemId,
          action: 'update',
          version: updated?.version ?? 1,
          data: sharedDomainUpdated,
        });
        await helpers.publishOutbox(
          eventScope,
          itemId,
          LIBRARY_EVENT_TYPES.ITEM_UPDATED,
          sharedDomainUpdated,
        );
        helpers?.onAfterCommit?.(invalidateUpdatedItemCache);
      });
    } else {
      await this.command.applyItemAiMetadataUpdate({
        itemId,
        mergedMetadata,
      });
    }

    if (!ranPostCommitHook) {
      await invalidateUpdatedItemCache();
    }
  }

  async emptyTrash(userId: string, projectId?: string) {
    const validProjectId = normalizeSpaceId(projectId);
    let ranPostCommitHook = false;
    const { succeededIds, failedIds, fileIdsToDelete } =
      await this.libraryTx.executeInTransaction(async (tx, helpers) => {
        ranPostCommitHook = typeof helpers.onAfterCommit === 'function';
        const res = await executeEmptyTrashInTx({
          command: this.command,
          userId,
          tx,
          helpers,
          validProjectId,
        });
        if (res.succeededIds.length > 0) {
          helpers.onAfterCommit?.(() =>
            this.cacheCoordinator.invalidateBulkItemsCache(
              res.succeededIds,
              userId,
              validProjectId,
            ),
          );
        }
        return res;
      });
    if (succeededIds.length > 0 && !ranPostCommitHook) {
      await this.cacheCoordinator.invalidateBulkItemsCache(
        succeededIds,
        userId,
        validProjectId,
      );
    }
    if (fileIdsToDelete.length > 0) {
      await this.command.deleteStorageFilesBatch(fileIdsToDelete, {
        spaceId: resolveSpaceId({ userId, spaceId: validProjectId }),
      });
    }
    return {
      success: true,
      purgedCount: succeededIds.length,
      succeededIds,
      failedIds,
    };
  }
}

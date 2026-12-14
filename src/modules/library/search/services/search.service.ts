import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { SearchRepository } from '@/modules/library/search/repositories/search.repository';
import {
  SearchItemsQueryDto,
  SearchPageAnchorsQueryDto,
} from '@/modules/library/search/dto/search-items.dto';
import type {
  SearchOptions,
  FacetResult,
  PageTextExtraction,
  PageAnchorMatch,
} from '@/modules/library/search/types/search.types';
import {
  isProjectSpaceId,
  isSafeSearchRegex,
  parseSafeSearchRegex,
  SearchQueryEngine,
  ItemsMapper,
  SubsystemUnavailableException,
  LIBRARY_EVENT_TYPES,
  DomainEventEnvelope,
  CatalogItemSummary,
  SEARCH_FACADE,
  ISearchFacade,
  getArrayField,
  getErrorMessage,
  getNumberField,
  getStringField,
  isRecord,
} from '@/modules/library/core';
import { OnEvent } from '@nestjs/event-emitter';

export {
  isSafeSearchRegex,
  parseSafeSearchRegex,
  SEARCH_FACADE,
  SearchItemsQueryDto,
  SearchPageAnchorsQueryDto,
};
export type { ISearchFacade, SearchOptions, FacetResult, PageAnchorMatch };

function parsePageExtractions(raw: unknown): PageTextExtraction[] {
  if (!Array.isArray(raw)) return [];
  const out: PageTextExtraction[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const pageIndex = getNumberField(entry, 'pageIndex');
    const textContent = getStringField(entry, 'textContent');
    if (pageIndex === undefined || textContent === undefined) continue;
    const charOffset = getNumberField(entry, 'charOffset');
    const itemId = getStringField(entry, 'itemId');
    out.push({
      pageIndex,
      textContent,
      ...(charOffset !== undefined ? { charOffset } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
    });
  }
  return out;
}

function toCatalogItemSummary(
  mapped: Record<string, unknown>,
  fallback: {
    id: string;
    title: string;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  },
): CatalogItemSummary {
  return {
    ...mapped,
    id: typeof mapped.id === 'string' ? mapped.id : fallback.id,
    title: typeof mapped.title === 'string' ? mapped.title : fallback.title,
    version:
      typeof mapped.version === 'number' ? mapped.version : fallback.version,
    createdAt:
      mapped.createdAt instanceof Date ? mapped.createdAt : fallback.createdAt,
    updatedAt:
      mapped.updatedAt instanceof Date ? mapped.updatedAt : fallback.updatedAt,
  };
}

function buildContextualSnippet(
  textContent: string,
  pos: number,
  matchLen: number,
): string {
  const snippetStart = Math.max(0, pos - 60);
  const snippetEnd = Math.min(textContent.length, pos + matchLen + 60);
  return textContent
    .substring(snippetStart, snippetEnd)
    .replace(/\s+/g, ' ')
    .trim();
}

function createPageAnchorMatch(
  attachmentId: string,
  page: { pageIndex: number; textContent: string; charOffset?: number },
  matchPos: number,
  matchLen: number,
): PageAnchorMatch {
  const charOffsetStart = (page.charOffset ?? 0) + matchPos;
  const charOffsetEnd = charOffsetStart + matchLen;
  const snippet = buildContextualSnippet(page.textContent, matchPos, matchLen);
  return {
    attachmentId,
    pageIndex: page.pageIndex,
    snippet,
    charOffsetStart,
    charOffsetEnd,
    text: snippet,
    startOffset: charOffsetStart,
    endOffset: charOffsetEnd,
  };
}

@Injectable()
export class FullTextProvider {
  private static readonly MAX_MATCHES_PER_ATTACHMENT = 200;
  private static readonly MAX_MATCHES_PER_PAGE = 50;
  private readonly searchRepo: SearchRepository;

  constructor(@Optional() searchRepo?: SearchRepository) {
    if (!searchRepo) {
      throw new SubsystemUnavailableException(
        'FullTextProvider requires SearchRepository',
        { service: 'SearchIndex' },
      );
    }
    this.searchRepo = searchRepo;
  }

  async indexAttachmentPages(
    attachmentId: string,
    pages: PageTextExtraction[],
  ): Promise<void> {
    await this.searchRepo.replaceAttachmentPageIndex(attachmentId, pages);
  }

  async searchPageAnchors(
    attachmentId: string,
    term: string,
    pageIndex?: number,
  ): Promise<PageAnchorMatch[]> {
    const trimmedTerm = (term ?? '').trim();
    const safeRegex = parseSafeSearchRegex(trimmedTerm);
    const normalizedTerm = trimmedTerm.toLowerCase();
    const foldedTerm = SearchQueryEngine.stripDiacritics(normalizedTerm);
    if (!safeRegex && normalizedTerm.length < 2) return [];

    const pages = await this.searchRepo.findAttachmentPages(
      attachmentId,
      pageIndex,
      safeRegex ? undefined : normalizedTerm,
    );
    const matches: PageAnchorMatch[] = [];
    const scanStartTime = Date.now();
    const MAX_REGEX_SCAN_TIME_MS = 250;

    for (const page of pages) {
      if (safeRegex && Date.now() - scanStartTime > MAX_REGEX_SCAN_TIME_MS) {
        break;
      }
      const textContent = (page.textContent || '').slice(0, 100_000);
      let pageMatches = 0;

      if (safeRegex) {
        safeRegex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while (
          (match = safeRegex.exec(textContent)) !== null &&
          matches.length < FullTextProvider.MAX_MATCHES_PER_ATTACHMENT &&
          pageMatches < FullTextProvider.MAX_MATCHES_PER_PAGE
        ) {
          if (Date.now() - scanStartTime > MAX_REGEX_SCAN_TIME_MS) {
            break;
          }
          const matchedText = match[0] || '';
          if (matchedText.length === 0) {
            safeRegex.lastIndex++;
            continue;
          }
          pageMatches++;
          matches.push(
            createPageAnchorMatch(
              attachmentId,
              page,
              match.index,
              matchedText.length,
            ),
          );
        }
      } else {
        const lower = textContent.toLowerCase();
        let pos = 0;
        while (
          (pos = lower.indexOf(normalizedTerm, pos)) !== -1 &&
          matches.length < FullTextProvider.MAX_MATCHES_PER_ATTACHMENT &&
          pageMatches < FullTextProvider.MAX_MATCHES_PER_PAGE
        ) {
          pageMatches++;
          matches.push(
            createPageAnchorMatch(
              attachmentId,
              page,
              pos,
              normalizedTerm.length,
            ),
          );
          pos += normalizedTerm.length;
        }

        // Diacritic-insensitive fallback on the page if exact lowercase had no hits
        if (
          pageMatches === 0 &&
          foldedTerm.length >= 2 &&
          SearchQueryEngine.stripDiacritics(lower).includes(foldedTerm)
        ) {
          const foldedChunks: string[] = [];
          const foldedToRawIdx: number[] = [];
          for (let i = 0; i < lower.length; i++) {
            const chFolded = SearchQueryEngine.stripDiacritics(lower[i]);
            for (let j = 0; j < chFolded.length; j++) {
              foldedToRawIdx.push(i);
            }
            foldedChunks.push(chFolded);
          }
          const foldedText = foldedChunks.join('');
          foldedToRawIdx.push(lower.length);

          let fPos = 0;
          while (
            (fPos = foldedText.indexOf(foldedTerm, fPos)) !== -1 &&
            matches.length < FullTextProvider.MAX_MATCHES_PER_ATTACHMENT &&
            pageMatches < FullTextProvider.MAX_MATCHES_PER_PAGE
          ) {
            pageMatches++;
            const rawStart = foldedToRawIdx[fPos] ?? fPos;
            const rawEnd =
              foldedToRawIdx[fPos + foldedTerm.length] ??
              rawStart + foldedTerm.length;
            matches.push(
              createPageAnchorMatch(
                attachmentId,
                page,
                rawStart,
                Math.max(1, rawEnd - rawStart),
              ),
            );
            fPos += foldedTerm.length;
          }
        }
      }

      if (matches.length >= FullTextProvider.MAX_MATCHES_PER_ATTACHMENT) break;
    }

    return matches;
  }
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private readonly fullText: FullTextProvider;

  constructor(
    private readonly searchRepo: SearchRepository,
    @Optional() fullText?: FullTextProvider,
  ) {
    this.fullText = fullText ?? new FullTextProvider(this.searchRepo);
  }

  /**
   * Faceted search returning items, facets, and cursor pagination metadata.
   */
  async search(userId: string, dto: SearchItemsQueryDto) {
    const effectiveQuery = dto.query ?? dto.q ?? '';
    const effectiveItemType = dto.itemType ?? dto.type;
    const effectiveYearFrom = dto.yearFrom ?? dto.fromYear;
    const effectiveYearTo = dto.yearTo ?? dto.toYear;
    const effectiveSortBy = dto.sortBy ?? dto.orderBy;
    const effectiveSortOrder = dto.sortOrder ?? dto.orderDirection;

    let searchOptions: SearchOptions = {
      q: effectiveQuery,
      collectionId: dto.collectionId,
      tagId: dto.tagId,
      limit: dto.limit,
      cursor: dto.cursor,
      projectId: dto.spaceId,
      ...(dto.searchMode !== undefined ? { searchMode: dto.searchMode } : {}),
      ...(dto.view !== undefined ? { view: dto.view } : {}),
      ...(dto.includeSubcollections !== undefined
        ? { includeSubcollections: dto.includeSubcollections }
        : {}),
      ...(dto.tag !== undefined ? { tag: dto.tag } : {}),
      ...(dto.hasFile !== undefined ? { hasFile: dto.hasFile } : {}),
      ...(dto.hasNotes !== undefined ? { hasNotes: dto.hasNotes } : {}),
      ...(dto.readStatus !== undefined ? { readStatus: dto.readStatus } : {}),
      ...(dto.page !== undefined ? { page: dto.page } : {}),
      ...(effectiveItemType !== undefined
        ? { itemType: effectiveItemType }
        : {}),
      ...(effectiveYearFrom !== undefined
        ? { yearFrom: effectiveYearFrom }
        : {}),
      ...(effectiveYearTo !== undefined ? { yearTo: effectiveYearTo } : {}),
      ...(effectiveSortBy !== undefined ? { sortBy: effectiveSortBy } : {}),
      ...(effectiveSortOrder !== undefined
        ? { sortOrder: effectiveSortOrder }
        : {}),
    };

    if (typeof this.searchRepo.prepareSearchOptions === 'function') {
      searchOptions = await this.searchRepo.prepareSearchOptions(
        userId,
        searchOptions,
      );
    }

    const [searchResult, facets, directCount] = await Promise.all([
      this.searchRepo.searchItems(userId, searchOptions),
      dto.includeFacets === false
        ? Promise.resolve<FacetResult>({ itemTypes: {}, years: {}, tags: {} })
        : this.searchRepo.computeFacets(userId, searchOptions),
      dto.includeFacets === false && this.searchRepo.countSearchItems
        ? this.searchRepo.countSearchItems(userId, searchOptions)
        : Promise.resolve<number | undefined>(undefined),
    ]);

    const pageCount = searchResult.items.length;
    const facetSum = Object.values(facets?.itemTypes || {}).reduce(
      (sum, count) => sum + (typeof count === 'number' ? count : 0),
      0,
    );
    const totalCount =
      dto.includeFacets === false && typeof directCount === 'number'
        ? Math.max(directCount, pageCount)
        : Math.max(facetSum, pageCount);

    const mappedItems: CatalogItemSummary[] = searchResult.items.map((item) => {
      const itemRecord: Record<string, unknown> = { ...item };
      const flattened =
        ItemsMapper.mapFlattenedState(itemRecord, userId) ??
        ItemsMapper.toDomain(itemRecord);
      return toCatalogItemSummary(flattened, {
        id: item.id,
        title: item.title,
        version: item.version,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      });
    });

    return {
      items: mappedItems,
      total: totalCount,
      facets,
      nextCursor: searchResult.nextCursor ?? null,
      meta: {
        cursor: searchResult.nextCursor,
        hasNextPage: searchResult.hasNextPage,
        pageCount,
        totalCount,
      },
    };
  }

  /**
   * Search PDF attachment pages for text occurrences and character offsets.
   */
  async searchPageAnchors(
    userId: string,
    attachmentId: string,
    term: string,
    pageIndex?: number,
    projectId?: string,
  ): Promise<PageAnchorMatch[]> {
    const trimmed = term?.trim();
    if (!trimmed) {
      return [];
    }

    const attachment =
      await this.searchRepo.findAttachmentWithItem(attachmentId);
    const ownerItem = attachment?.item;
    const ownerProjectId = getStringField(ownerItem, 'projectId');
    const ownerUserId = getStringField(ownerItem, 'userId');
    const isAuthorized = Boolean(
      ownerItem &&
      (isProjectSpaceId(projectId)
        ? (ownerProjectId ?? ownerItem.spaceId) === projectId.trim()
        : ownerItem.spaceId
          ? ownerItem.spaceId === userId
          : ownerUserId === userId && !ownerProjectId),
    );
    if (!isAuthorized) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }

    return this.fullText.searchPageAnchors(attachmentId, trimmed, pageIndex);
  }

  async indexAttachmentPages(
    attachmentId: string,
    pages: PageTextExtraction[],
  ): Promise<void> {
    if (!attachmentId || !Array.isArray(pages) || pages.length === 0) return;
    await this.searchRepo.replaceAttachmentPageIndex(attachmentId, pages);
  }

  async deleteItemSearchIndex(itemId: string): Promise<void> {
    if (!itemId) return;
    await this.searchRepo.deleteFullTextIndexByItemId(itemId);
  }

  async deleteAttachmentSearchIndex(attachmentId: string): Promise<void> {
    if (!attachmentId) return;
    await this.searchRepo.deleteFullTextIndexByAttachmentId(attachmentId);
  }

  async invalidateFacetsCache(spaceId: string): Promise<void> {
    if (!spaceId) return;
    await this.searchRepo.invalidateFacets(spaceId);
  }

  async indexItem(item: {
    id: string;
    userId?: string;
    projectId?: string;
  }): Promise<{ indexed: boolean }> {
    const spaceId = item.projectId || item.userId;
    if (typeof this.searchRepo.refreshItemSearchIndex === 'function') {
      return this.searchRepo.refreshItemSearchIndex(item.id, spaceId);
    }
    if (spaceId) {
      await this.invalidateFacetsCache(spaceId);
    }
    return { indexed: Boolean(item.id) };
  }
}

/**
 * Unified SearchEventsSubscriber for Search Bounded Context.
 * Coordinates full-text index cleanup and Redis search/facet cache invalidations
 * across domain events.
 */
@Injectable()
export class SearchEventsSubscriber {
  private readonly logger = new Logger(SearchEventsSubscriber.name);

  constructor(
    private readonly searchService: SearchService,
    @Optional()
    private readonly searchRepo?: SearchRepository,
  ) {}

  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_CREATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_RESTORED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_REINDEXED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_MERGED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_TAGGED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_UNTAGGED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_INGESTED_URL, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_INGESTED_DOI, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_INGESTED_BIBTEX, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.NOTE_CREATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.NOTE_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.NOTE_DELETED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ANNOTATION_CREATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ANNOTATION_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ANNOTATION_DELETED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ATTACHMENT_CREATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ATTACHMENT_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.ATTACHMENT_DELETED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.TAG_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.TAG_DELETED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_UPDATED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_DELETED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_ITEM_ADDED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_ITEM_REMOVED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_ITEMS_ASSIGNED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.COLLECTION_ITEMS_DETACHED, { async: true })
  @OnEvent(LIBRARY_EVENT_TYPES.READING_STATE_UPDATED, { async: true })
  async handleItemChanged(event: DomainEventEnvelope): Promise<void> {
    const payload = event?.payload;
    const payloadAttachmentId = getStringField(payload, 'attachmentId');
    const payloadPages = getArrayField(payload, 'pages');

    if (payloadAttachmentId && payloadPages) {
      try {
        await this.searchService.indexAttachmentPages(
          payloadAttachmentId,
          parsePageExtractions(payloadPages),
        );
      } catch (err: unknown) {
        this.logger.error(
          `[SearchEvents] Failed to index attachment pages on ${event.eventType} for ${payloadAttachmentId}: ${getErrorMessage(err, 'Unknown error')}`,
        );
      }
    }

    const isItemAggregateEvent =
      event.eventType.startsWith('library.item.') ||
      event.eventType === LIBRARY_EVENT_TYPES.READING_STATE_UPDATED;
    const isTagAggregateEvent =
      event.eventType === LIBRARY_EVENT_TYPES.TAG_UPDATED ||
      event.eventType === LIBRARY_EVENT_TYPES.TAG_DELETED;

    const itemIdsToIndex = new Set<string>();
    const directItemId =
      getStringField(payload, 'itemId') ||
      (isItemAggregateEvent
        ? getStringField(payload, 'id') || event?.aggregateId
        : undefined);
    if (directItemId) {
      itemIdsToIndex.add(directItemId);
    }

    const batchItemIds =
      getArrayField(payload, 'affectedItemIds') ||
      getArrayField(payload, 'itemIds');
    if (batchItemIds) {
      for (const id of batchItemIds) {
        if (typeof id === 'string' && id) {
          itemIdsToIndex.add(id);
        }
      }
    }

    const spaceId = this.resolveEventSpaceId(event);
    if (
      isTagAggregateEvent &&
      itemIdsToIndex.size === 0 &&
      typeof this.searchRepo?.findItemIdsByTagId === 'function'
    ) {
      const tagId = getStringField(payload, 'id') || event?.aggregateId;
      if (tagId) {
        try {
          const taggedIds = await this.searchRepo.findItemIdsByTagId(
            tagId,
            spaceId,
          );
          for (const id of taggedIds) {
            itemIdsToIndex.add(id);
          }
        } catch (err: unknown) {
          this.logger.warn(
            `[SearchEvents] Failed to resolve tagged items for ${tagId}: ${getErrorMessage(err, 'Unknown error')}`,
          );
        }
      }
    }

    let cacheAlreadyInvalidated = false;

    if (
      itemIdsToIndex.size > 0 &&
      typeof this.searchService?.indexItem === 'function'
    ) {
      for (const itemId of itemIdsToIndex) {
        try {
          await this.searchService.indexItem({
            id: itemId,
            projectId: spaceId,
          });
          cacheAlreadyInvalidated = true;
        } catch (err: unknown) {
          this.logger.warn(
            `[SearchEvents] Failed to refresh search_vector on ${event.eventType} for ${itemId}: ${getErrorMessage(err, 'Unknown error')}`,
          );
        }
      }
    }

    if (!spaceId || cacheAlreadyInvalidated) return;

    try {
      await this.searchService?.invalidateFacetsCache?.(spaceId);
    } catch (err: unknown) {
      this.logger.warn(
        `[SearchEvents] Failed to invalidate facet cache on ${event.eventType}: ${getErrorMessage(err, 'Unknown error')}`,
      );
    }
  }

  @OnEvent(LIBRARY_EVENT_TYPES.ATTACHMENT_PAGES_EXTRACTED, { async: true })
  async handleAttachmentPagesExtracted(
    event:
      | DomainEventEnvelope<{
          attachmentId?: string;
          itemId?: string;
          pages?: PageTextExtraction[];
        }>
      | {
          attachmentId?: string;
          itemId?: string;
          pages?: PageTextExtraction[];
        },
  ): Promise<void> {
    const rawPayload: unknown =
      event && 'payload' in event && isRecord(event.payload)
        ? event.payload
        : event;
    const attachmentId =
      getStringField(rawPayload, 'attachmentId') ||
      (event && 'aggregateId' in event ? event.aggregateId : undefined);
    const pages = parsePageExtractions(getArrayField(rawPayload, 'pages'));
    if (pages.length === 0) return;

    if (!attachmentId) return;

    const payloadItemId = getStringField(rawPayload, 'itemId');
    try {
      await this.searchService.indexAttachmentPages(
        attachmentId,
        payloadItemId
          ? pages.map((p) => ({ ...p, itemId: p.itemId ?? payloadItemId }))
          : pages,
      );
      let spaceId =
        event && 'eventType' in event
          ? this.resolveEventSpaceId(event)
          : getStringField(rawPayload, 'spaceId') ||
            getStringField(rawPayload, 'projectId') ||
            getStringField(rawPayload, 'userId');
      if (
        !spaceId &&
        typeof this.searchRepo?.findAttachmentWithItem === 'function'
      ) {
        const att = await this.searchRepo
          .findAttachmentWithItem(attachmentId)
          .catch(() => null);
        spaceId = att?.item?.spaceId ?? undefined;
      }
      if (spaceId) {
        await this.searchService?.invalidateFacetsCache?.(spaceId);
      }
    } catch (err: unknown) {
      this.logger.error(
        `[SearchEvents] Failed to index extracted pages for attachment ${attachmentId}: ${getErrorMessage(err, 'Unknown error')}`,
      );
    }
  }

  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_DELETED, { async: true })
  async handleItemDeleted(event: DomainEventEnvelope): Promise<void> {
    const spaceId = this.resolveEventSpaceId(event);
    if (!spaceId || !this.searchService?.invalidateFacetsCache) return;

    try {
      await this.searchService.invalidateFacetsCache(spaceId);
    } catch (err: unknown) {
      this.logger.warn(
        `[SearchEvents] Facet cache invalidation error on ITEM_DELETED: ${getErrorMessage(err, 'Unknown error')}`,
      );
    }
  }

  @OnEvent(LIBRARY_EVENT_TYPES.ITEM_PURGED, { async: true })
  async handleItemPurged(event: DomainEventEnvelope): Promise<void> {
    const payload = event?.payload;
    const itemId =
      event?.aggregateId ||
      getStringField(payload, 'id') ||
      getStringField(payload, 'itemId');
    if (!itemId) return;

    const isMergedDuplicate = Boolean(
      getStringField(payload, 'reason') === 'merged_into' ||
      getStringField(payload, 'mergedIntoId') ||
      getStringField(payload, 'primaryId'),
    );

    const cleanupTasks: Promise<unknown>[] = [];
    if (!isMergedDuplicate) {
      if (typeof this.searchService?.deleteItemSearchIndex === 'function') {
        cleanupTasks.push(
          this.searchService
            .deleteItemSearchIndex(itemId)
            .catch((err: unknown) =>
              this.logger.error(
                `[SearchEvents] FTS cleanup error for item ${itemId}: ${getErrorMessage(err, 'Unknown error')}`,
              ),
            ),
        );
      } else if (this.searchRepo?.deleteFullTextIndexByItemId) {
        cleanupTasks.push(
          this.searchRepo
            .deleteFullTextIndexByItemId(itemId)
            .catch((err: unknown) =>
              this.logger.error(
                `[SearchEvents] FTS cleanup error for item ${itemId}: ${getErrorMessage(err, 'Unknown error')}`,
              ),
            ),
        );
      }
    }

    const spaceId = this.resolveEventSpaceId(event);
    if (spaceId && this.searchService?.invalidateFacetsCache) {
      cleanupTasks.push(
        this.searchService
          .invalidateFacetsCache(spaceId)
          .catch((err: unknown) =>
            this.logger.warn(
              `[SearchEvents] Facet cache invalidation error: ${getErrorMessage(err, 'Unknown error')}`,
            ),
          ),
      );
    }

    await Promise.allSettled(cleanupTasks);
  }

  @OnEvent(LIBRARY_EVENT_TYPES.ATTACHMENT_DELETED, { async: true })
  async handleDomainAttachmentDeleted(
    event: DomainEventEnvelope,
  ): Promise<void> {
    const attachmentId = event.aggregateId;
    if (!attachmentId) return;

    this.logger.debug(
      `[SearchEvents] Cleaning up FTS index for deleted attachment ${attachmentId}`,
    );
    try {
      if (
        typeof this.searchService?.deleteAttachmentSearchIndex === 'function'
      ) {
        await this.searchService.deleteAttachmentSearchIndex(attachmentId);
      } else if (this.searchRepo?.deleteFullTextIndexByAttachmentId) {
        await this.searchRepo.deleteFullTextIndexByAttachmentId(attachmentId);
      }
    } catch (err: unknown) {
      this.logger.error(
        `[SearchEvents] Attachment FTS cleanup failed for ${attachmentId}: ${getErrorMessage(err, 'Unknown error')}`,
      );
    }
  }

  private resolveEventSpaceId(event: DomainEventEnvelope): string | undefined {
    const payload = event?.payload;
    return (
      event?.spaceId ||
      event?.projectId ||
      getStringField(payload, 'projectId') ||
      event?.userId ||
      getStringField(payload, 'userId')
    );
  }
}

import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService, RedisCacheService } from '@/core';
import { Prisma } from '@prisma/client';
import {
  SearchOptions,
  FacetResult,
  SearchSpecificationBuilder,
  TextSearchSpecification,
  sanitizeSearchQuery,
} from '@/modules/library/search/domain/item-search.policy';
import {
  isProjectSpaceId,
  LIBRARY_REDIS_KEYS,
  SingleFlightCoalescer,
  SearchQueryEngine,
  getErrorMessage,
} from '@/modules/library/core';
import {
  isValidUuid,
  sanitizeUuidSearchOptions,
  resolveSearchCollectionOptions,
  buildSearchItemsCacheKey,
  buildSearchFacetCacheKey,
  aggregateFacetGroups,
  buildSearchFtsMatchingIdsSql,
  buildSearchFtsSqlQuery,
  buildSearchTrgmFallbackSqlQuery,
} from './search-sql.repository';

export type { SearchOptions, FacetResult };

@Injectable()
export class SearchRepository implements OnModuleInit {
  private readonly logger = new Logger(SearchRepository.name);
  private static readonly MAX_SCOPE_VERSIONS = 1000;
  private readonly scopeVersions = new Map<string, string>();
  private readonly singleFlight = new SingleFlightCoalescer();

  private applyJitter(baseTtlSeconds: number): number {
    const jitter = Math.floor(baseTtlSeconds * 0.1 * (Math.random() * 2 - 1));
    return Math.max(1, baseTtlSeconds + jitter);
  }

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.checkFtsColumnExists();
  }

  private getClient(tx?: Prisma.TransactionClient) {
    return tx || this.prisma;
  }

  private resolveSearchSpaceId(
    userId: string,
    options?: SearchOptions,
  ): string {
    return options?.spaceId?.trim() || userId;
  }

  private setLocalScopeVersion(spaceId: string, version: string): void {
    if (this.scopeVersions.has(spaceId)) {
      this.scopeVersions.delete(spaceId);
    } else if (this.scopeVersions.size >= SearchRepository.MAX_SCOPE_VERSIONS) {
      const oldestKey = this.scopeVersions.keys().next().value;
      if (oldestKey !== undefined) this.scopeVersions.delete(oldestKey);
    }
    this.scopeVersions.set(spaceId, version);
  }

  async resolveScopeVersion(spaceId: string): Promise<string> {
    const normalizedScope = (spaceId || '').trim();
    if (!normalizedScope) return '1';

    if (this.cache?.get) {
      try {
        const versionKey = LIBRARY_REDIS_KEYS.searchVersion(normalizedScope);
        const redisVer = await this.cache.get<string | number>(versionKey);
        const rawVerStr =
          typeof redisVer === 'string'
            ? redisVer
            : typeof redisVer === 'number'
              ? String(redisVer)
              : '';
        if (rawVerStr.trim().length > 0) {
          const resolved = rawVerStr.trim();
          this.setLocalScopeVersion(normalizedScope, resolved);
          return resolved;
        }
        if (redisVer === null || redisVer === undefined) {
          const hadLocal = this.scopeVersions.has(normalizedScope);
          const prevVer =
            parseInt(this.scopeVersions.get(normalizedScope) || '1', 10) || 1;
          const nextVer = hadLocal ? String(prevVer + 1) : '1';
          this.setLocalScopeVersion(normalizedScope, nextVer);
          await this.cache.set?.(versionKey, nextVer, 86400);
          return nextVer;
        }
      } catch (err: unknown) {
        const errMsg = getErrorMessage(err, 'Unknown error');
        this.logger.debug(`Scope version lookup fallback: ${errMsg}`);
      }
    }

    const fallbackVer = this.scopeVersions.get(normalizedScope) || '1';
    this.setLocalScopeVersion(normalizedScope, fallbackVer);
    return fallbackVer;
  }

  private buildBaseWhere(
    userId: string,
    options: SearchOptions,
  ): Prisma.LibraryItemWhereInput {
    return SearchSpecificationBuilder.baseFromOptions(
      userId,
      sanitizeUuidSearchOptions(options),
    ).toPrismaWhere();
  }
  private buildTextWhereIlike(
    queryText: string,
    searchMode?: string,
  ): Prisma.LibraryItemWhereInput {
    return new TextSearchSpecification(queryText, searchMode).toPrismaWhere();
  }

  private static readonly ITEM_SEARCH_INCLUDE = (userId: string) => ({
    contributors: { orderBy: { orderIndex: 'asc' as const } },
    attachments: { where: { deletedAt: null }, take: 5 },
    itemTags: { include: { tag: true } },
    collectionItems: {
      where: { collection: { deletedAt: null } },
      include: { collection: true },
    },
    states: { where: { userId }, take: 1 },
    identifiers: true,
  });

  private hasInvalidUuidFilter(
    options: SearchOptions,
    checkCursor: boolean = false,
  ): boolean {
    return Boolean(
      (options.collectionId && !isValidUuid(options.collectionId)) ||
      (options.tagId && !isValidUuid(options.tagId)) ||
      (isProjectSpaceId(options.spaceId) &&
        !isValidUuid(options.spaceId.trim())) ||
      (checkCursor && options.cursor && !isValidUuid(options.cursor)),
    );
  }

  private async resolveMatchingSearchWhere(
    client: Prisma.TransactionClient | PrismaService,
    userId: string,
    rawOptions: SearchOptions,
  ): Promise<Prisma.LibraryItemWhereInput> {
    const resolvedOptions = await resolveSearchCollectionOptions(
      client,
      userId,
      rawOptions,
    );
    const q = resolvedOptions.q?.trim();
    const ftsSanitized = sanitizeSearchQuery(q);
    let textWhere: Prisma.LibraryItemWhereInput = {};

    if (q) {
      if (ftsSanitized && this.hasFtsColumn()) {
        try {
          const builtIds = buildSearchFtsMatchingIdsSql({
            userId,
            options: resolvedOptions,
            queryText: ftsSanitized,
            limit: 5000,
          });
          if (!builtIds) {
            textWhere = this.buildTextWhereIlike(q, resolvedOptions.searchMode);
          } else {
            const rawRunner =
              typeof client.$queryRaw === 'function' ? client : this.prisma;
            let ftsRows =
              await rawRunner.$queryRaw<Array<{ id: string }>>(builtIds);
            if (ftsRows.length === 0 && ftsSanitized.trim().length >= 3) {
              const trgmBuilt = buildSearchTrgmFallbackSqlQuery({
                userId,
                options: resolvedOptions,
                queryText: ftsSanitized,
                limit: 500,
              });
              if (trgmBuilt) {
                try {
                  ftsRows =
                    await rawRunner.$queryRaw<Array<{ id: string }>>(trgmBuilt);
                } catch (err) {
                  // pg_trgm may be missing. Inside a transaction the failed
                  // statement aborts the tx, so we must not continue using it.
                  if (client !== this.prisma) throw err;
                  this.logger.warn(
                    `Trigram fallback failed (pg_trgm missing?): ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  );
                }
              }
            }
            textWhere = { id: { in: ftsRows.map((r) => r.id) } };
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // A failed raw query aborts an enclosing transaction; falling back
          // would only produce "current transaction is aborted" errors.
          if (client !== this.prisma) {
            this.logger.error(`FTS query failed inside transaction: ${msg}`);
            throw err;
          }
          this.logger.warn(`FTS query failed, falling back to ILIKE: ${msg}`);
          textWhere = this.buildTextWhereIlike(q, resolvedOptions.searchMode);
        }
      } else {
        textWhere = this.buildTextWhereIlike(q, resolvedOptions.searchMode);
      }
    }

    return {
      ...this.buildBaseWhere(userId, resolvedOptions),
      ...textWhere,
    };
  }

  async prepareSearchOptions(
    userId: string,
    options: SearchOptions,
    tx?: Prisma.TransactionClient,
  ): Promise<SearchOptions> {
    if (this.hasInvalidUuidFilter(options)) return options;
    return resolveSearchCollectionOptions(this.getClient(tx), userId, options);
  }

  async searchItems(
    userId: string,
    options: SearchOptions,
    tx?: Prisma.TransactionClient,
  ) {
    if (this.hasInvalidUuidFilter(options, true)) {
      return { items: [], nextCursor: undefined, hasNextPage: false };
    }

    const limit = Math.min(Math.max(options.limit ?? 20, 1), 500);
    const queryText = options.q?.trim();

    if (!tx && this.cache) {
      const spaceId = this.resolveSearchSpaceId(userId, options);
      const version = await this.resolveScopeVersion(spaceId);
      const cacheKey = buildSearchItemsCacheKey(
        userId,
        options,
        queryText,
        limit,
        version,
      );

      if (typeof this.cache.wrap === 'function') {
        return this.singleFlight.execute(cacheKey, () =>
          this.cache!.wrap(
            cacheKey,
            () =>
              this.executeSearchItems(userId, options, queryText, limit, tx),
            this.applyJitter(60),
          ),
        );
      }
      return this.singleFlight.execute(cacheKey, async () => {
        const cached =
          await this.cache!.get<
            Awaited<ReturnType<typeof this.executeSearchItems>>
          >(cacheKey);
        if (
          cached &&
          typeof cached === 'object' &&
          'items' in cached &&
          Array.isArray(cached.items)
        ) {
          return cached;
        }
        const fresh = await this.executeSearchItems(
          userId,
          options,
          queryText,
          limit,
          tx,
        );
        await this.cache!.set?.(cacheKey, fresh, this.applyJitter(60));
        return fresh;
      });
    }

    return this.executeSearchItems(userId, options, queryText, limit, tx);
  }

  private async executeSearchItems(
    userId: string,
    rawOptions: SearchOptions,
    queryText: string | undefined,
    limit: number,
    tx?: Prisma.TransactionClient,
  ) {
    const options = await resolveSearchCollectionOptions(
      this.getClient(tx),
      userId,
      rawOptions,
    );
    const ftsSanitized = sanitizeSearchQuery(queryText);
    // A failed raw PostgreSQL statement aborts the current transaction. Do not
    // probe FTS inside a caller-owned transaction and then attempt a fallback
    // on the poisoned client; use the transactional ILIKE path directly.
    if (tx) {
      return this.searchItemsIlike(userId, options, limit, tx);
    }
    if (queryText && ftsSanitized && this.hasFtsColumn()) {
      try {
        return await this.searchItemsFts(
          userId,
          options,
          ftsSanitized,
          limit,
          tx,
        );
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`FTS query failed, falling back to ILIKE: ${errMsg}`);
      }
    }
    return await this.searchItemsIlike(userId, options, limit, tx);
  }

  private async searchItemsFts(
    userId: string,
    options: SearchOptions,
    queryText: string,
    limit: number,
    tx?: Prisma.TransactionClient,
  ) {
    const built = buildSearchFtsSqlQuery({ userId, options, queryText, limit });
    if (!built) return { items: [], nextCursor: undefined, hasNextPage: false };

    const client = this.getClient(tx);
    const rawRunner =
      typeof client.$queryRaw === 'function' ? client : this.prisma;
    let rows = await rawRunner.$queryRaw<Array<{ id: string }>>(built);

    if (rows.length === 0 && !options.cursor && queryText.trim().length >= 3) {
      const trgmBuilt = buildSearchTrgmFallbackSqlQuery({
        userId,
        options,
        queryText,
        limit,
      });
      if (trgmBuilt) {
        try {
          rows = await rawRunner.$queryRaw<Array<{ id: string }>>(trgmBuilt);
        } catch (_err) {
          // pg_trgm extension may not be installed in all environments; ignore when unavailable
        }
      }
    }

    let hasNextPage = false;
    let nextCursor: string | undefined;
    const ids = rows.map((r) => r.id);

    if (ids.length > limit) {
      hasNextPage = true;
      ids.pop();
      nextCursor = ids[ids.length - 1];
    }

    if (ids.length === 0)
      return { items: [], nextCursor: undefined, hasNextPage: false };

    const items = await client.libraryItem.findMany({
      where: {
        ...this.buildBaseWhere(userId, options),
        id: { in: ids },
      },
      include: SearchRepository.ITEM_SEARCH_INCLUDE(userId),
    });

    const orderMap = new Map(ids.map((id, idx) => [id, idx]));
    items.sort(
      (a, b) => (orderMap.get(a.id) ?? 999) - (orderMap.get(b.id) ?? 999),
    );

    return { items, nextCursor, hasNextPage };
  }

  private async searchItemsIlike(
    userId: string,
    options: SearchOptions,
    limit: number,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    const q = options.q?.trim();

    const baseWhere = this.buildBaseWhere(userId, options);
    const textWhere = q
      ? this.buildTextWhereIlike(q, options.searchMode)
      : undefined;
    const where: Prisma.LibraryItemWhereInput = textWhere
      ? { AND: [baseWhere, textWhere] }
      : baseWhere;

    const effectiveSortBy = options.sortBy || options.orderBy;
    const effectiveSortDir: Prisma.SortOrder =
      (options.sortOrder || options.orderDirection) === 'asc' ? 'asc' : 'desc';

    const orderBy: Prisma.LibraryItemOrderByWithRelationInput[] =
      effectiveSortBy === 'year'
        ? [
            { year: { sort: effectiveSortDir, nulls: 'last' } },
            { id: effectiveSortDir },
          ]
        : effectiveSortBy === 'title'
          ? [{ title: effectiveSortDir }, { id: effectiveSortDir }]
          : effectiveSortBy === 'authors' ||
              effectiveSortBy === 'creator' ||
              effectiveSortBy === 'firstAuthor'
            ? [
                { firstAuthor: { sort: effectiveSortDir, nulls: 'last' } },
                { id: effectiveSortDir },
              ]
            : effectiveSortBy === 'publication' ||
                effectiveSortBy === 'publicationTitle'
              ? [
                  {
                    publicationTitle: {
                      sort: effectiveSortDir,
                      nulls: 'last',
                    },
                  },
                  { id: effectiveSortDir },
                ]
              : effectiveSortBy === 'citationKey'
                ? [
                    { citationKey: { sort: effectiveSortDir, nulls: 'last' } },
                    { id: effectiveSortDir },
                  ]
                : effectiveSortBy === 'deletedAt' ||
                    effectiveSortBy === 'dateDeleted'
                  ? [
                      { deletedAt: { sort: effectiveSortDir, nulls: 'last' } },
                      { id: effectiveSortDir },
                    ]
                  : effectiveSortBy === 'updatedAt' ||
                      effectiveSortBy === 'dateModified'
                    ? [
                        { updatedAt: effectiveSortDir },
                        { id: effectiveSortDir },
                      ]
                    : [
                        { createdAt: effectiveSortDir },
                        { id: effectiveSortDir },
                      ];

    const page = options.page && options.page > 0 ? options.page : 1;

    return client.libraryItem
      .findMany({
        where,
        orderBy,
        take: limit + 1,
        ...(options.cursor && isValidUuid(options.cursor)
          ? { cursor: { id: options.cursor }, skip: 1 }
          : page > 1
            ? { skip: (page - 1) * limit }
            : {}),
        include: SearchRepository.ITEM_SEARCH_INCLUDE(userId),
      })
      .then((items) => {
        let hasNextPage = false;
        let nextCursor: string | undefined;
        if (items.length > limit) {
          hasNextPage = true;
          items.pop();
          nextCursor = items[items.length - 1]?.id;
        }
        return { items, nextCursor, hasNextPage };
      });
  }

  async countSearchItems(
    userId: string,
    options: SearchOptions,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    if (this.hasInvalidUuidFilter(options)) {
      return 0;
    }

    const client = this.getClient(tx);
    if (!client.libraryItem?.count) return 0;
    const where = await this.resolveMatchingSearchWhere(
      client,
      userId,
      options,
    );
    return client.libraryItem.count({ where });
  }

  async computeFacets(
    userId: string,
    options: SearchOptions,
    tx?: Prisma.TransactionClient,
  ): Promise<FacetResult> {
    const spaceId = this.resolveSearchSpaceId(userId, options);
    const version = await this.resolveScopeVersion(spaceId);
    const cacheKey = buildSearchFacetCacheKey(userId, options, version);

    const computeFreshFacets = async (): Promise<FacetResult> => {
      if (this.cache) {
        try {
          const cached = await this.cache.get<FacetResult>(cacheKey);
          if (cached && typeof cached === 'object' && 'itemTypes' in cached)
            return cached;
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.logger.debug(`Facet cache lookup error: ${errMsg}`);
        }
      }

      if (this.hasInvalidUuidFilter(options)) {
        return { itemTypes: {}, years: {}, tags: {} };
      }

      const client = this.getClient(tx);
      const where = await this.resolveMatchingSearchWhere(
        client,
        userId,
        options,
      );

      const [typeGroups, yearGroups, tagItems] = await Promise.all([
        client.libraryItem.groupBy({
          by: ['itemType'],
          where,
          _count: { _all: true },
        }),
        client.libraryItem.groupBy({
          by: ['year'],
          where,
          _count: { _all: true },
        }),
        client.libraryItemTag.findMany({
          where: { item: where },
          take: 1000,
          select: { tag: { select: { name: true } } },
        }),
      ]);

      const facetResult: FacetResult = aggregateFacetGroups({
        typeGroups,
        yearGroups,
        tagItems,
      });

      if (this.cache) {
        try {
          await this.cache.set(cacheKey, facetResult, this.applyJitter(120));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.debug(`Facet cache set error: ${message}`);
        }
      }

      return facetResult;
    };

    return tx
      ? computeFreshFacets()
      : this.singleFlight.execute(cacheKey, computeFreshFacets);
  }

  async invalidateFacets(spaceId: string): Promise<void> {
    const normalizedScope = (spaceId || '').trim();
    if (!normalizedScope) return;
    let baseVer = Number(this.scopeVersions.get(normalizedScope) || '1') || 1;
    if (this.cache?.get) {
      let redisVer: string | null | undefined;
      try {
        redisVer = await this.cache.get<string>(
          LIBRARY_REDIS_KEYS.searchVersion(normalizedScope),
        );
      } catch (_err) {
        // Non-fatal fallback to local version
      }
      const parsedRedis = Number(redisVer);
      if (Number.isFinite(parsedRedis) && parsedRedis > baseVer) {
        baseVer = parsedRedis;
      }
    }
    let nextVer = String(baseVer + 1);

    if (this.cache) {
      const versionKey = LIBRARY_REDIS_KEYS.searchVersion(normalizedScope);
      const cacheWithIncr = this.cache as RedisCacheService & {
        incr?: (key: string, ttlSeconds?: number) => Promise<number>;
      };
      if (typeof cacheWithIncr.incr === 'function') {
        let incremented: number | undefined;
        try {
          incremented = await cacheWithIncr.incr(versionKey, 86400);
        } catch (_err) {
          // Fallback to set
        }
        if (
          incremented !== undefined &&
          Number.isFinite(incremented) &&
          incremented > 0
        ) {
          nextVer = String(incremented);
        }
      }
      this.setLocalScopeVersion(normalizedScope, nextVer);
      // All search & facet keys are version-stamped by searchVersion; atomic INCR/SET
      // invalidates them in O(1) without O(K_redis) SCAN+DEL keyspace sweeps.
      if (typeof cacheWithIncr.incr !== 'function') {
        await this.cache.set?.(versionKey, nextVer, 86400);
      }
    } else {
      this.setLocalScopeVersion(normalizedScope, nextVer);
    }
  }

  /**
   * Checks if the search_vector FTS column exists on Item.
   * Used to gracefully degrade to ILIKE before the migration has run.
   *
   * Cached after first successful query to avoid repeated pg_attribute checks.
   */
  private ftsColumnExists: boolean | null = null;

  private hasFtsColumn(): boolean {
    // Optimistic: assume it exists unless explicitly determined otherwise
    // The actual check happens via try/catch in searchItemsFts
    return this.ftsColumnExists !== false;
  }

  /**
   * Call during app startup (OnModuleInit) to warm the FTS column check.
   */
  async checkFtsColumnExists(): Promise<void> {
    try {
      const res = await this.prisma.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname = 'library_items'
          AND a.attname = 'search_vector'
          AND NOT a.attisdropped
        LIMIT 1
      `;
      this.ftsColumnExists = Array.isArray(res) && res.length > 0;
      if (this.ftsColumnExists) {
        this.logger.log(
          'PostgreSQL FTS: search_vector column found — full-text search enabled',
        );
      } else {
        this.logger.warn(
          'PostgreSQL FTS: search_vector column not found on table "library_items" — run migration "add_catalog_item_fts" to enable. Falling back to ILIKE.',
        );
      }
    } catch (err: unknown) {
      // Leave ftsColumnExists as null on transient startup errors so FTS isn't permanently disabled.
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `PostgreSQL FTS: search_vector column check failed transiently (${errMsg}) — keeping optimistic FTS mode.`,
      );
    }
  }

  // Search Attachment Anchor Operations
  async findAttachmentWithItem(attachmentId: string) {
    return this.prisma.attachment.findFirst({
      where: {
        id: attachmentId,
        deletedAt: null,
        item: {
          deletedAt: null,
        },
      },
      include: {
        item: { select: { id: true, spaceId: true, createdById: true } },
      },
    });
  }

  // EventHandler Index Cleanup Operations
  async refreshItemSearchIndex(
    itemId: string,
    spaceId?: string,
  ): Promise<{ indexed: boolean; spaceId?: string }> {
    let resolvedScope = spaceId;
    if (itemId && this.prisma?.libraryItem?.findUnique) {
      const item = await this.prisma.libraryItem.findUnique({
        where: { id: itemId },
        select: {
          id: true,
          spaceId: true,
          createdById: true,
          deletedAt: true,
          title: true,
          abstract: true,
          publicationTitle: true,
          contributors: { select: { fullName: true, lastName: true } },
          itemTags: { select: { tag: { select: { name: true } } } },
        },
      });
      if (!item || item.deletedAt !== null) {
        if (resolvedScope) {
          await this.invalidateFacets(resolvedScope);
        }
        return { indexed: false, spaceId: resolvedScope };
      }
      resolvedScope = resolvedScope || item.spaceId || item.createdById;

      if (
        this.hasFtsColumn() &&
        typeof this.prisma.$executeRaw === 'function'
      ) {
        try {
          const rawTitle = typeof item.title === 'string' ? item.title : '';
          const rawAbstract =
            typeof item.abstract === 'string' ? item.abstract : '';
          const rawPub =
            typeof item.publicationTitle === 'string'
              ? item.publicationTitle
              : '';
          const rawContributors = Array.isArray(item.contributors)
            ? item.contributors
                .map((c) => `${c.fullName || ''} ${c.lastName || ''}`)
                .join(' ')
            : '';
          const rawTags = Array.isArray(item.itemTags)
            ? item.itemTags.map((it) => it.tag?.name || '').join(' ')
            : '';

          const foldedTitle = SearchQueryEngine.stripDiacritics(rawTitle);
          const foldedAuthorsTags = SearchQueryEngine.stripDiacritics(
            `${rawContributors} ${rawTags}`,
          );
          const foldedAbstractPub = SearchQueryEngine.stripDiacritics(
            `${rawAbstract} ${rawPub}`,
          );

          await this.prisma.$executeRaw`
            UPDATE "library_items" i
            SET "search_vector" =
              setweight(to_tsvector('english', COALESCE(i."title", '') || ' ' || COALESCE(i."citation_key", '') || ' ' || COALESCE(i."doi", '')), 'A') ||
              setweight(to_tsvector('simple', ${foldedTitle}), 'A') ||
              setweight(to_tsvector('simple', COALESCE((
                SELECT string_agg(COALESCE(c."full_name", '') || ' ' || COALESCE(c."last_name", ''), ' ')
                FROM "contributors" c
                WHERE c."item_id" = i."id"
              ), '') || ' ' || COALESCE((
                SELECT string_agg(t."name", ' ')
                FROM "library_item_tags" it
                JOIN "library_tags" t ON t."id" = it."tag_id"
                WHERE it."item_id" = i."id"
              ), '') || ' ' || ${foldedAuthorsTags}), 'B') ||
              setweight(to_tsvector('english', COALESCE(i."abstract", '') || ' ' || ${foldedAbstractPub}), 'B') ||
              setweight(to_tsvector('english', COALESCE(i."publication_title", '')), 'C')
            WHERE i."id" = ${itemId}::uuid
              AND i."deleted_at" IS NULL
          `;
        } catch (err: unknown) {
          const msg = getErrorMessage(err, 'Unknown error');
          this.logger.debug(
            `Best-effort search_vector update skipped for item ${itemId}: ${msg}`,
          );
        }
      }
    }

    if (resolvedScope) {
      await this.invalidateFacets(resolvedScope);
    }

    return { indexed: Boolean(itemId), spaceId: resolvedScope };
  }

  async findItemIdsByTagId(tagId: string, spaceId?: string): Promise<string[]> {
    if (!tagId || typeof this.prisma?.libraryItemTag?.findMany !== 'function') {
      return [];
    }
    const rows = await this.prisma.libraryItemTag.findMany({
      where: {
        tagId,
        item: {
          deletedAt: null,
          ...(spaceId ? { spaceId } : {}),
        },
      },
      select: { itemId: true },
      take: 500,
    });
    return rows.map((r) => r.itemId);
  }

  async deleteFullTextIndexByItemId(itemId: string): Promise<void> {
    await this.prisma.fullTextIndex.deleteMany({
      where: { attachment: { itemId } },
    });
  }

  async deleteFullTextIndexByAttachmentId(attachmentId: string): Promise<void> {
    await this.prisma.fullTextIndex.deleteMany({ where: { attachmentId } });
  }

  async replaceAttachmentPageIndex(
    attachmentId: string,
    pages: Array<{
      pageIndex: number;
      textContent: string;
      charOffset?: number;
      itemId?: string;
    }>,
    _itemId?: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.fullTextIndex.deleteMany({ where: { attachmentId } });
      if (pages.length === 0) {
        return;
      }
      const activeAttachment = await tx.attachment.findFirst({
        where: {
          id: attachmentId,
          deletedAt: null,
          item: { deletedAt: null },
        },
        select: { id: true },
      });
      if (!activeAttachment) {
        return;
      }
      for (let i = 0; i < pages.length; i += 100) {
        const chunk = pages.slice(i, i + 100);
        await tx.fullTextIndex.createMany({
          data: chunk.map((page) => ({
            attachmentId,
            pageIndex: page.pageIndex,
            textContent: (page.textContent || '').replace(/\0/g, ''),
            charOffset: page.charOffset ?? 0,
          })),
        });
      }
    });
  }

  async findAttachmentPages(
    attachmentId: string,
    pageIndexOrSearchTerm?: number | string,
    searchTerm?: string,
  ): Promise<
    Array<{ pageIndex: number; textContent: string; charOffset: number }>
  > {
    const resolvedPageIndex =
      typeof pageIndexOrSearchTerm === 'number'
        ? pageIndexOrSearchTerm
        : undefined;
    const resolvedSearchTerm =
      typeof pageIndexOrSearchTerm === 'string'
        ? pageIndexOrSearchTerm
        : searchTerm;
    const trimmedTerm = resolvedSearchTerm?.trim();
    const baseWhere: Prisma.FullTextIndexWhereInput = {
      attachmentId,
      attachment: { deletedAt: null, item: { deletedAt: null } },
      ...(resolvedPageIndex !== undefined
        ? { pageIndex: resolvedPageIndex }
        : {}),
    };
    const pageSelect = {
      pageIndex: true,
      textContent: true,
      charOffset: true,
    } as const;

    const dbPages = await this.prisma.fullTextIndex.findMany({
      where: {
        ...baseWhere,
        ...(trimmedTerm
          ? { textContent: { contains: trimmedTerm, mode: 'insensitive' } }
          : {}),
      },
      select: pageSelect,
      orderBy: { pageIndex: 'asc' },
      take: trimmedTerm ? 200 : 1000,
    });

    if (dbPages.length === 0 && trimmedTerm) {
      const foldedTerm = SearchQueryEngine.stripDiacritics(trimmedTerm).trim();
      if (foldedTerm.length >= 2) {
        const allPages = await this.prisma.fullTextIndex.findMany({
          where: baseWhere,
          select: pageSelect,
          orderBy: { pageIndex: 'asc' },
          take: 500,
        });
        return allPages.map((p) => ({
          pageIndex: p.pageIndex,
          textContent: p.textContent || '',
          charOffset: p.charOffset ?? 0,
        }));
      }
    }

    return dbPages.map((p) => ({
      pageIndex: p.pageIndex,
      textContent: p.textContent || '',
      charOffset: p.charOffset ?? 0,
    }));
  }
}

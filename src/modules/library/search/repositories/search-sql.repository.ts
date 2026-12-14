import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { isUuid as isValidUuid } from '@/core';
import {
  SearchOptions,
  FacetResult,
  extractSearchQueryIdentifiers,
} from '@/modules/library/search/domain/item-search.policy';
import {
  isProjectSpaceId,
  LIBRARY_REDIS_KEYS,
  SearchQueryEngine,
  collectDescendantCollectionIds,
  getCountAll,
  normalizeCanonicalItemType,
} from '@/modules/library/core';

export { isValidUuid };

export function sanitizeUuidSearchOptions(
  options: SearchOptions,
): SearchOptions {
  return {
    ...options,
    ...(options.projectId !== undefined
      ? {
          projectId:
            isProjectSpaceId(options.projectId) &&
            isValidUuid(options.projectId.trim())
              ? options.projectId.trim()
              : undefined,
        }
      : {}),
    ...(options.collectionId !== undefined
      ? {
          collectionId: isValidUuid(options.collectionId)
            ? options.collectionId
            : undefined,
        }
      : {}),
    ...(options.collectionIds !== undefined
      ? {
          collectionIds: Array.isArray(options.collectionIds)
            ? options.collectionIds.filter(isValidUuid)
            : undefined,
        }
      : {}),
    ...(options.targetCollectionIds !== undefined
      ? {
          targetCollectionIds: Array.isArray(options.targetCollectionIds)
            ? options.targetCollectionIds.filter(isValidUuid)
            : undefined,
        }
      : {}),
    ...(options.tagId !== undefined
      ? {
          tagId: isValidUuid(options.tagId) ? options.tagId : undefined,
        }
      : {}),
    ...(options.cursor !== undefined
      ? {
          cursor: isValidUuid(options.cursor) ? options.cursor : undefined,
        }
      : {}),
  };
}

export async function resolveSearchCollectionOptions(
  client: {
    libraryCollection?: {
      findMany?: (args: {
        where: Record<string, unknown>;
        select: { id: true; parentId: true };
      }) => Promise<Array<{ id: string; parentId: string | null }>>;
    };
    collection?: {
      findMany?: (args: {
        where: Record<string, unknown>;
        select: { id: true; parentId: true };
      }) => Promise<Array<{ id: string; parentId: string | null }>>;
    };
  },
  userId: string,
  options: SearchOptions,
): Promise<SearchOptions> {
  const collectionDelegate = client?.libraryCollection ?? client?.collection;
  if (
    !options.collectionId ||
    !isValidUuid(options.collectionId) ||
    (options.collectionIds && options.collectionIds.length > 0) ||
    options.includeSubcollections === false ||
    options.recursive === false ||
    typeof collectionDelegate?.findMany !== 'function'
  ) {
    return options;
  }

  try {
    const hasProject =
      isProjectSpaceId(options.projectId) &&
      isValidUuid(options.projectId.trim());
    const collections = await collectionDelegate.findMany({
      where: {
        deletedAt: null,
        spaceId: hasProject ? options.projectId!.trim() : userId,
      },
      select: { id: true, parentId: true },
    });
    if (!Array.isArray(collections) || collections.length === 0) {
      return options;
    }

    const descendants = collectDescendantCollectionIds(
      collections,
      options.collectionId,
    );
    if (descendants.length > 0) {
      return {
        ...options,
        collectionIds: [options.collectionId, ...descendants],
      };
    }
    return {
      ...options,
      collectionIds: [options.collectionId],
    };
  } catch {
    // Non-fatal: keep direct collectionId filter if hierarchy lookup fails
  }

  return options;
}

export function buildSearchItemsCacheKey(
  userId: string,
  options: SearchOptions,
  queryText: string | undefined,
  limit: number,
  version: string = '1',
): string {
  const scopeKey = isProjectSpaceId(options.projectId)
    ? `proj:${options.projectId}:u:${userId}`
    : `user:${userId}`;
  const effectiveType = options.itemType || options.type || '';
  const normalizedCacheInput = {
    userId,
    q: queryText || '',
    searchMode: options.searchMode || '',
    view: options.view || '',
    cursor: options.cursor || '',
    page: options.page ?? 1,
    limit,
    projectId: options.projectId || '',
    collectionId: options.collectionId || '',
    collectionIds: Array.isArray(options.collectionIds)
      ? [...options.collectionIds].filter(isValidUuid).sort()
      : [],
    targetCollectionIds: Array.isArray(options.targetCollectionIds)
      ? [...options.targetCollectionIds].filter(isValidUuid).sort()
      : [],
    includeSubcollections: options.includeSubcollections ?? true,
    tagId: options.tagId || '',
    tag: options.tag || '',
    hasFile: options.hasFile ?? null,
    hasNotes: options.hasNotes ?? null,
    isRetracted: options.isRetracted ?? null,
    onlyFlagged: options.onlyFlagged ?? null,
    readStatus: options.readStatus || '',
    itemType: Array.isArray(effectiveType)
      ? [...effectiveType].sort()
      : effectiveType,
    yearFrom: options.yearFrom ?? options.fromYear ?? null,
    yearTo: options.yearTo ?? options.toYear ?? null,
    sortBy: options.sortBy || options.orderBy || '',
    sortOrder: options.sortOrder || options.orderDirection || '',
    version,
  };
  const filterHash = createHash('sha256')
    .update(JSON.stringify(normalizedCacheInput))
    .digest('hex');
  return LIBRARY_REDIS_KEYS.searchItems(scopeKey, version, filterHash);
}

export function buildSearchFacetCacheKey(
  userId: string,
  options: SearchOptions,
  version: string = '1',
): string {
  const sanitized = sanitizeUuidSearchOptions(options);
  const scopeKey = isProjectSpaceId(sanitized.projectId)
    ? `proj:${sanitized.projectId}`
    : `user:${userId}`;
  const hasPerUserFilter = Boolean(
    sanitized.view === 'starred' ||
    sanitized.view === 'my-publications' ||
    sanitized.onlyFlagged ||
    sanitized.readStatus,
  );
  const filterHash = createHash('sha256')
    .update(
      JSON.stringify({
        q: sanitized.q?.trim() || '',
        searchMode: sanitized.searchMode || '',
        view: sanitized.view || '',
        projectId: sanitized.projectId,
        ...(isProjectSpaceId(sanitized.projectId) && hasPerUserFilter
          ? { userId }
          : {}),
        collectionId: sanitized.collectionId,
        collectionIds: Array.isArray(sanitized.collectionIds)
          ? [...sanitized.collectionIds].sort()
          : [],
        targetCollectionIds: Array.isArray(sanitized.targetCollectionIds)
          ? [...sanitized.targetCollectionIds].sort()
          : [],
        includeSubcollections: sanitized.includeSubcollections ?? true,
        tagId: sanitized.tagId,
        tag: sanitized.tag || '',
        hasFile: sanitized.hasFile ?? null,
        hasNotes: sanitized.hasNotes ?? null,
        isRetracted: sanitized.isRetracted ?? null,
        onlyFlagged: sanitized.onlyFlagged ?? null,
        readStatus: sanitized.readStatus || '',
        itemType: sanitized.itemType || sanitized.type,
        yearFrom: sanitized.yearFrom ?? sanitized.fromYear,
        yearTo: sanitized.yearTo ?? sanitized.toYear,
        version,
      }),
    )
    .digest('hex');
  return LIBRARY_REDIS_KEYS.searchFacets(scopeKey, version, filterHash);
}

export function aggregateFacetGroups(params: {
  typeGroups: Array<{ itemType?: string | null }>;
  yearGroups: Array<{ year?: number | null }>;
  tagItems: Array<{ tag?: { name?: string | null } | null }>;
}): FacetResult {
  const itemTypes: Record<string, number> = {};
  for (const g of params.typeGroups || []) {
    if (g.itemType) {
      itemTypes[g.itemType] = getCountAll(g);
    }
  }

  const years: Record<number, number> = {};
  for (const g of params.yearGroups || []) {
    if (g.year != null) {
      years[g.year] = getCountAll(g);
    }
  }

  const tags: Record<string, number> = {};
  for (const t of params.tagItems || []) {
    const tagName = t?.tag?.name;
    if (tagName) {
      tags[tagName] = (tags[tagName] || 0) + 1;
    }
  }

  return { itemTypes, years, tags };
}

function escapeLikePattern(val: string): string {
  return val.replace(/[%_\\]/g, '\\$&');
}

const ITEM_FTS_VECTOR_SQL = Prisma.sql`COALESCE(search_vector, setweight(to_tsvector('english', COALESCE(title, '')), 'A') || setweight(to_tsvector('english', COALESCE(abstract, '')), 'B') || setweight(to_tsvector('english', COALESCE(publication_title, '')), 'C'))`;

function buildFtsWhereClause(params: {
  scopeParamVal: string;
  hasProject: boolean;
  userId?: string;
  options: SearchOptions;
  queryText: string;
}): {
  whereClause: Prisma.Sql;
  tsQuerySqlExpr: Prisma.Sql;
} | null {
  const { scopeParamVal, hasProject, userId, options, queryText } = params;
  const rawQuery = options.q?.trim() || queryText;
  const ids = extractSearchQueryIdentifiers(rawQuery);
  const escapedLikeQuery = escapeLikePattern(queryText);
  const likePattern = `%${escapedLikeQuery}%`;

  const tsQuerySqlExpr = Prisma.sql`plainto_tsquery('english', ${queryText}::text)`;

  const searchMode =
    options.searchMode === 'title_creator_year'
      ? 'title_creator_year'
      : options.searchMode === 'fields_tags'
        ? 'fields_tags'
        : 'everything';

  const textOrClauses: Prisma.Sql[] = [];

  if (searchMode === 'title_creator_year') {
    const titleCreatorFtsVector = Prisma.sql`(setweight(to_tsvector('english', COALESCE(title, '')), 'A') || setweight(to_tsvector('simple', COALESCE(first_author, '')), 'B'))`;
    textOrClauses.push(
      Prisma.sql`${titleCreatorFtsVector} @@ ${tsQuerySqlExpr}`,
      Prisma.sql`LOWER(COALESCE(title, '')) LIKE LOWER(${likePattern}::text)`,
      Prisma.sql`EXISTS (SELECT 1 FROM "contributors" c WHERE c.item_id = "library_items".id AND (LOWER(COALESCE(c.full_name, '')) LIKE LOWER(${likePattern}::text) OR LOWER(COALESCE(c.last_name, '')) LIKE LOWER(${likePattern}::text)))`,
    );
    if (/^\d{4}$/.test(rawQuery)) {
      textOrClauses.push(Prisma.sql`year = ${Number(rawQuery)}`);
    }
  } else {
    textOrClauses.push(
      Prisma.sql`${ITEM_FTS_VECTOR_SQL} @@ ${tsQuerySqlExpr}`,
      Prisma.sql`LOWER(COALESCE(title, '')) LIKE LOWER(${likePattern}::text)`,
      Prisma.sql`LOWER(COALESCE(citation_key, '')) LIKE LOWER(${likePattern}::text)`,
      Prisma.sql`EXISTS (SELECT 1 FROM "contributors" c WHERE c.item_id = "library_items".id AND (LOWER(COALESCE(c.full_name, '')) LIKE LOWER(${likePattern}::text) OR LOWER(COALESCE(c.last_name, '')) LIKE LOWER(${likePattern}::text)))`,
      Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it JOIN "library_tags" t ON t.id = it.tag_id WHERE it.item_id = "library_items".id AND LOWER(t.name) LIKE LOWER(${likePattern}::text))`,
    );

    if (searchMode === 'everything') {
      textOrClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_notes" n WHERE n.item_id = "library_items".id AND n.deleted_at IS NULL AND (LOWER(COALESCE(n.title, '')) LIKE LOWER(${likePattern}::text) OR LOWER(COALESCE(n.content_md, '')) LIKE LOWER(${likePattern}::text)))`,
        Prisma.sql`EXISTS (SELECT 1 FROM "attachments" a WHERE a.item_id = "library_items".id AND a.deleted_at IS NULL AND LOWER(COALESCE(a.filename, '')) LIKE LOWER(${likePattern}::text))`,
        Prisma.sql`EXISTS (SELECT 1 FROM "attachments" a JOIN "annotations" ann ON ann.attachment_id = a.id WHERE a.item_id = "library_items".id AND a.deleted_at IS NULL AND ann.deleted_at IS NULL AND (LOWER(COALESCE(ann.quote_text, '')) LIKE LOWER(${likePattern}::text) OR LOWER(COALESCE(ann.comment, '')) LIKE LOWER(${likePattern}::text)))`,
        Prisma.sql`EXISTS (SELECT 1 FROM "attachments" a JOIN "full_text_indexes" fti ON fti.attachment_id = a.id WHERE a.item_id = "library_items".id AND a.deleted_at IS NULL AND (fti.search_vector @@ ${tsQuerySqlExpr} OR fti.text_content ILIKE ${likePattern}::text))`,
      );
    }

    const pushIdentifierMatch = (
      jsonOrColSql: Prisma.Sql,
      likeVal: string,
      identType?: string,
    ) => {
      if (identType) {
        textOrClauses.push(
          Prisma.sql`(${jsonOrColSql} LIKE ${likeVal}::text OR EXISTS (SELECT 1 FROM "item_identifiers" ii WHERE ii."item_id" = "library_items"."id" AND LOWER(ii."type") = ${identType}::text AND LOWER(ii."value") LIKE LOWER(${likeVal}::text)))`,
        );
      } else {
        textOrClauses.push(
          Prisma.sql`(${jsonOrColSql} LIKE ${likeVal}::text OR EXISTS (SELECT 1 FROM "item_identifiers" ii WHERE ii."item_id" = "library_items"."id" AND LOWER(ii."value") LIKE LOWER(${likeVal}::text)))`,
        );
      }
    };

    if (ids.cleanDoi) {
      pushIdentifierMatch(
        Prisma.sql`LOWER(COALESCE(doi, ''))`,
        `%${escapeLikePattern(ids.cleanDoi.toLowerCase())}%`,
        'doi',
      );
    }
    if (ids.cleanIsbn) {
      pushIdentifierMatch(
        Prisma.sql`LOWER(COALESCE(isbn, metadata->>'isbn', ''))`,
        `%${escapeLikePattern(ids.cleanIsbn.toLowerCase())}%`,
        'isbn',
      );
    }
    if (ids.cleanArxivBase || ids.cleanArxiv) {
      pushIdentifierMatch(
        Prisma.sql`LOWER(COALESCE(arxiv_id, metadata->>'arxivId', ''))`,
        `%${escapeLikePattern((ids.cleanArxivBase || ids.cleanArxiv)!.toLowerCase())}%`,
        'arxiv',
      );
    }
    if (ids.cleanPmid) {
      pushIdentifierMatch(
        Prisma.sql`LOWER(COALESCE(pmid, metadata->>'pmid', ''))`,
        `%${escapeLikePattern(ids.cleanPmid.toLowerCase())}%`,
        'pmid',
      );
    }
    if (ids.cleanPmcid) {
      pushIdentifierMatch(
        Prisma.sql`UPPER(COALESCE(pmcid, metadata->>'pmcid', ''))`,
        `%${escapeLikePattern(ids.cleanPmcid.toUpperCase())}%`,
        'pmcid',
      );
    }
    if (ids.cleanIssn) {
      pushIdentifierMatch(
        Prisma.sql`UPPER(COALESCE(issn, metadata->>'issn', ''))`,
        `%${escapeLikePattern(ids.cleanIssn.toUpperCase())}%`,
        'issn',
      );
    }
  }

  const view = options.view ?? 'all';
  const baseFilters: Prisma.Sql[] = [
    Prisma.sql`space_id = ${scopeParamVal}::uuid`,
    view === 'trash'
      ? Prisma.sql`deleted_at IS NOT NULL`
      : Prisma.sql`deleted_at IS NULL`,
    Prisma.sql`(${Prisma.join(textOrClauses, ' OR ')})`,
  ];

  const effectiveUserUuid = !hasProject
    ? scopeParamVal
    : userId && isValidUuid(userId)
      ? userId
      : null;

  if (view === 'unfiled') {
    baseFilters.push(
      Prisma.sql`NOT EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id)`,
    );
  } else if (view === 'starred') {
    if (effectiveUserUuid) {
      baseFilters.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.is_starred = true)`,
      );
    }
  } else if (view === 'my-publications' || view === 'publications') {
    if (effectiveUserUuid) {
      if (isProjectSpaceId(options.projectId)) {
        baseFilters.push(
          Prisma.sql`EXISTS (SELECT 1 FROM "user_publications" p WHERE p.item_id = "library_items".id AND p.user_id = ${effectiveUserUuid}::uuid)`,
        );
      } else {
        baseFilters.push(
          Prisma.sql`(COALESCE(metadata->>'isMyPublication', 'false') = 'true' OR EXISTS (SELECT 1 FROM "user_publications" p WHERE p.item_id = "library_items".id AND p.user_id = ${effectiveUserUuid}::uuid))`,
        );
      }
    } else {
      baseFilters.push(
        Prisma.sql`COALESCE(metadata->>'isMyPublication', 'false') = 'true'`,
      );
    }
  } else if (view === 'retracted') {
    baseFilters.push(
      Prisma.sql`(is_retracted = true OR COALESCE(metadata->>'isRetracted', 'false') = 'true')`,
    );
  }

  const rawItemType = options.itemType || options.type;
  if (rawItemType) {
    const typeList = Array.from(
      new Set(
        (Array.isArray(rawItemType) ? rawItemType : [rawItemType])
          .flatMap((t) => t.split(','))
          .map((t) => normalizeCanonicalItemType(t))
          .filter(Boolean),
      ),
    );
    if (typeList.length === 1) {
      baseFilters.push(Prisma.sql`"type" = ${typeList[0]}`);
    } else if (typeList.length > 1) {
      baseFilters.push(Prisma.sql`"type" = ANY(${typeList}::text[])`);
    }
  }

  const effectiveYearFrom = options.yearFrom ?? options.fromYear;
  if (effectiveYearFrom !== undefined && effectiveYearFrom !== null) {
    baseFilters.push(Prisma.sql`year >= ${effectiveYearFrom}`);
  }
  const effectiveYearTo = options.yearTo ?? options.toYear;
  if (effectiveYearTo !== undefined && effectiveYearTo !== null) {
    baseFilters.push(Prisma.sql`year <= ${effectiveYearTo}`);
  }

  if (options.hasFile !== undefined) {
    baseFilters.push(Prisma.sql`has_file = ${options.hasFile}`);
  }

  if (options.hasNotes !== undefined) {
    baseFilters.push(
      options.hasNotes
        ? Prisma.sql`note_count > 0`
        : Prisma.sql`note_count = 0`,
    );
  }

  if (options.isRetracted !== undefined) {
    baseFilters.push(
      options.isRetracted
        ? Prisma.sql`(is_retracted = true OR COALESCE(metadata->>'isRetracted', 'false') = 'true')`
        : Prisma.sql`(is_retracted = false AND COALESCE(metadata->>'isRetracted', 'false') != 'true')`,
    );
  }

  if (options.onlyFlagged === true && effectiveUserUuid) {
    baseFilters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.is_starred = true)`,
    );
  }

  if (options.readStatus && options.readStatus !== 'all') {
    const validStatuses = ['unread', 'reading', 'completed'];
    const statuses = options.readStatus
      .split(',')
      .map((s) => (s.trim() === 'read' ? 'completed' : s.trim()))
      .filter((s) => validStatuses.includes(s));
    if (statuses.length > 0 && effectiveUserUuid) {
      if (statuses.includes('unread')) {
        if (statuses.length === 1) {
          baseFilters.push(
            Prisma.sql`(NOT EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid) OR EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.read_status::text = 'unread'))`,
          );
        } else {
          baseFilters.push(
            Prisma.sql`(NOT EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid) OR EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.read_status::text = ANY(${statuses}::text[])))`,
          );
        }
      } else if (statuses.length === 1) {
        baseFilters.push(
          Prisma.sql`EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.read_status::text = ${statuses[0]})`,
        );
      } else {
        baseFilters.push(
          Prisma.sql`EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${effectiveUserUuid}::uuid AND s.read_status::text = ANY(${statuses}::text[]))`,
        );
      }
    }
  }

  const rawCollectionIds =
    Array.isArray(options.collectionIds) && options.collectionIds.length > 0
      ? options.collectionIds
      : Array.isArray(options.targetCollectionIds)
        ? options.targetCollectionIds
        : [];
  const validCollectionIds = rawCollectionIds.filter(isValidUuid);
  if (validCollectionIds.length > 1) {
    baseFilters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ANY(${validCollectionIds}::uuid[]))`,
    );
  } else if (validCollectionIds.length === 1) {
    baseFilters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ${validCollectionIds[0]}::uuid)`,
    );
  } else if (options.collectionId) {
    if (!isValidUuid(options.collectionId)) {
      return null;
    }
    baseFilters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ${options.collectionId}::uuid)`,
    );
  }
  if (options.tagId) {
    if (!isValidUuid(options.tagId)) {
      return null;
    }
    baseFilters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it WHERE it.item_id = "library_items".id AND it.tag_id = ${options.tagId}::uuid)`,
    );
  }
  if (options.tag) {
    const tagNames = options.tag
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (tagNames.length === 1) {
      baseFilters.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it JOIN "library_tags" t ON t.id = it.tag_id WHERE it.item_id = "library_items".id AND LOWER(t.name) = ${tagNames[0]})`,
      );
    } else if (tagNames.length > 1) {
      baseFilters.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it JOIN "library_tags" t ON t.id = it.tag_id WHERE it.item_id = "library_items".id AND LOWER(t.name) = ANY(${tagNames}::text[]))`,
      );
    }
  }

  return {
    whereClause: Prisma.join(baseFilters, ' AND '),
    tsQuerySqlExpr,
  };
}

export function buildSearchFtsMatchingIdsSql(params: {
  userId: string;
  options: SearchOptions;
  queryText: string;
  limit?: number;
}): Prisma.Sql | null {
  const { userId, options, queryText, limit = 50000 } = params;
  const hasProject = isProjectSpaceId(options.projectId);
  const scopeParamVal = hasProject ? options.projectId!.trim() : userId;
  if (!isValidUuid(scopeParamVal)) {
    return null;
  }

  const builtWhere = buildFtsWhereClause({
    scopeParamVal,
    hasProject,
    userId,
    options,
    queryText,
  });
  if (!builtWhere) return null;

  const safeLimit = Math.max(1, Math.floor(limit));
  return Prisma.sql`SELECT id FROM "library_items" WHERE ${builtWhere.whereClause} LIMIT ${safeLimit}`;
}

export function buildSearchFtsSqlQuery(params: {
  userId: string;
  options: SearchOptions;
  queryText: string;
  limit: number;
}): Prisma.Sql | null {
  const { userId, options, queryText, limit } = params;
  const hasProject = isProjectSpaceId(options.projectId);
  const scopeParamVal = hasProject ? options.projectId!.trim() : userId;
  if (!isValidUuid(scopeParamVal)) {
    return null;
  }

  const builtWhere = buildFtsWhereClause({
    scopeParamVal,
    hasProject,
    userId,
    options,
    queryText,
  });
  if (!builtWhere) return null;

  const effectiveSortBy = options.sortBy || options.orderBy;
  const sortDir =
    (options.sortOrder || options.orderDirection) === 'asc'
      ? Prisma.sql`ASC`
      : Prisma.sql`DESC`;
  const escapedLikeQuery = escapeLikePattern(queryText);
  const prefixLike = `${escapedLikeQuery}%`;
  const substrLike = `%${escapedLikeQuery}%`;

  const orderExpr =
    effectiveSortBy === 'year'
      ? Prisma.sql`year ${sortDir} NULLS LAST, id ${sortDir}`
      : effectiveSortBy === 'title'
        ? Prisma.sql`NULLIF(TRIM(title), '') ${sortDir} NULLS LAST, id ${sortDir}`
        : effectiveSortBy === 'authors' ||
            effectiveSortBy === 'creator' ||
            effectiveSortBy === 'firstAuthor'
          ? Prisma.sql`NULLIF(TRIM(first_author), '') ${sortDir} NULLS LAST, id ${sortDir}`
          : effectiveSortBy === 'publication' ||
              effectiveSortBy === 'publicationTitle'
            ? Prisma.sql`NULLIF(TRIM(publication_title), '') ${sortDir} NULLS LAST, id ${sortDir}`
            : effectiveSortBy === 'citationKey'
              ? Prisma.sql`NULLIF(TRIM(citation_key), '') ${sortDir} NULLS LAST, id ${sortDir}`
              : effectiveSortBy === 'deletedAt' ||
                  effectiveSortBy === 'dateDeleted'
                ? Prisma.sql`deleted_at ${sortDir} NULLS LAST, id ${sortDir}`
                : effectiveSortBy === 'updatedAt' ||
                    effectiveSortBy === 'dateModified'
                  ? Prisma.sql`updated_at ${sortDir}, id ${sortDir}`
                  : effectiveSortBy === 'dateAdded' ||
                      effectiveSortBy === 'createdAt'
                    ? Prisma.sql`created_at ${sortDir}, id ${sortDir}`
                    : Prisma.sql`(
              ts_rank_cd(${ITEM_FTS_VECTOR_SQL}, ${builtWhere.tsQuerySqlExpr}, 32) +
              CASE
                WHEN LOWER(COALESCE(title, '')) = LOWER(${queryText}::text) THEN 2.0
                WHEN LOWER(COALESCE(title, '')) LIKE LOWER(${prefixLike}::text) THEN 1.0
                WHEN LOWER(COALESCE(title, '')) LIKE LOWER(${substrLike}::text) THEN 0.4
                ELSE 0.0
              END +
              CASE
                WHEN LOWER(COALESCE(citation_key, '')) = LOWER(${queryText}::text) OR LOWER(COALESCE(doi, '')) = LOWER(${queryText}::text) THEN 3.0
                ELSE 0.0
              END
            ) DESC, created_at DESC, id DESC`;

  let cursorCte: Prisma.Sql = Prisma.empty;
  let cursorFilter: Prisma.Sql = Prisma.empty;
  let offsetClause: Prisma.Sql = Prisma.empty;
  if (options.cursor) {
    if (!isValidUuid(options.cursor)) {
      return null;
    }
    cursorCte = Prisma.sql`, cursor_pos AS (
        SELECT _row_num FROM search_results WHERE id = ${options.cursor}::uuid
      )`;
    cursorFilter = Prisma.sql`WHERE EXISTS (SELECT 1 FROM cursor_pos) AND _row_num > (SELECT _row_num FROM cursor_pos)`;
  } else if (options.page && options.page > 1) {
    offsetClause = Prisma.sql` OFFSET ${(options.page - 1) * limit}`;
  }

  return Prisma.sql`WITH search_results AS (
         SELECT id, ROW_NUMBER() OVER (ORDER BY ${orderExpr}) AS _row_num
         FROM "library_items"
         WHERE ${builtWhere.whereClause}
       )${cursorCte}
       SELECT id FROM search_results
       ${cursorFilter}
       ORDER BY _row_num ASC
       LIMIT ${limit + 1}${offsetClause}`;
}

export function buildSearchTrgmFallbackSqlQuery(params: {
  userId: string;
  options: SearchOptions;
  queryText: string;
  limit: number;
  threshold?: number;
}): Prisma.Sql | null {
  const { userId, options, queryText, limit, threshold = 0.3 } = params;
  const trimmed = queryText.trim();
  if (trimmed.length < 3) return null;
  const hasProject = isProjectSpaceId(options.projectId);
  const scopeParamVal = hasProject ? options.projectId!.trim() : userId;
  if (!isValidUuid(scopeParamVal)) return null;

  const trgmQuery = SearchQueryEngine.stripDiacritics(trimmed) || trimmed;
  const whereClauses: Prisma.Sql[] = [
    Prisma.sql`space_id = ${scopeParamVal}::uuid`,
    options.view === 'trash'
      ? Prisma.sql`deleted_at IS NOT NULL`
      : Prisma.sql`deleted_at IS NULL`,
  ];

  const rawTrgmItemType = options.itemType || options.type;
  if (rawTrgmItemType && rawTrgmItemType !== 'all') {
    const rawTypes = Array.isArray(rawTrgmItemType)
      ? rawTrgmItemType
      : rawTrgmItemType.split(',');
    const types = Array.from(
      new Set(
        rawTypes
          .flatMap((t: string) => t.split(','))
          .map((t: string) => normalizeCanonicalItemType(t))
          .filter(Boolean),
      ),
    );
    if (types.length === 1) {
      whereClauses.push(Prisma.sql`"type" = ${types[0]}`);
    } else if (types.length > 1) {
      whereClauses.push(Prisma.sql`"type" = ANY(${types}::text[])`);
    }
  }
  if (options.yearFrom != null) {
    whereClauses.push(Prisma.sql`year >= ${options.yearFrom}`);
  }
  if (options.yearTo != null) {
    whereClauses.push(Prisma.sql`year <= ${options.yearTo}`);
  }
  if (options.hasFile === true) {
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "attachments" a WHERE a.item_id = "library_items".id AND a.deleted_at IS NULL)`,
    );
  } else if (options.hasFile === false) {
    whereClauses.push(
      Prisma.sql`NOT EXISTS (SELECT 1 FROM "attachments" a WHERE a.item_id = "library_items".id AND a.deleted_at IS NULL)`,
    );
  }
  if (options.hasNotes === true) {
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_notes" n WHERE n.item_id = "library_items".id AND n.deleted_at IS NULL)`,
    );
  }
  if (options.retracted === true || options.view === 'retracted') {
    whereClauses.push(Prisma.sql`is_retracted = true`);
  }
  if (options.unfiled === true || options.view === 'unfiled') {
    whereClauses.push(
      Prisma.sql`NOT EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id)`,
    );
  }
  const rawColIds =
    Array.isArray(options.collectionIds) && options.collectionIds.length > 0
      ? options.collectionIds
      : Array.isArray(options.targetCollectionIds)
        ? options.targetCollectionIds
        : [];
  const validColIds = rawColIds.filter(isValidUuid);
  if (validColIds.length > 1) {
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ANY(${validColIds}::uuid[]))`,
    );
  } else if (validColIds.length === 1) {
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ${validColIds[0]}::uuid)`,
    );
  } else if (options.collectionId) {
    if (!isValidUuid(options.collectionId)) return null;
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_collection_items" ci JOIN "library_collections" c ON c.id = ci.collection_id AND c.deleted_at IS NULL WHERE ci.item_id = "library_items".id AND ci.collection_id = ${options.collectionId}::uuid)`,
    );
  }
  if (options.tagId) {
    if (!isValidUuid(options.tagId)) return null;
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it WHERE it.item_id = "library_items".id AND it.tag_id = ${options.tagId}::uuid)`,
    );
  }
  if (options.tag) {
    const tagNames = options.tag
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (tagNames.length === 1) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it JOIN "library_tags" t ON t.id = it.tag_id WHERE it.item_id = "library_items".id AND LOWER(t.name) = ${tagNames[0]})`,
      );
    } else if (tagNames.length > 1) {
      whereClauses.push(
        Prisma.sql`EXISTS (SELECT 1 FROM "library_item_tags" it JOIN "library_tags" t ON t.id = it.tag_id WHERE it.item_id = "library_items".id AND LOWER(t.name) = ANY(${tagNames}::text[]))`,
      );
    }
  }
  if (
    (options.starred === true || options.view === 'starred') &&
    isValidUuid(userId)
  ) {
    whereClauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "library_item_states" s WHERE s.item_id = "library_items".id AND s.user_id = ${userId}::uuid AND s.is_starred = true)`,
    );
  }

  const whereSql = Prisma.join(whereClauses, ' AND ');
  return Prisma.sql`
    SELECT id
    FROM "library_items"
    WHERE ${whereSql}
      AND (
        word_similarity(${trgmQuery}::text, COALESCE(title, '')) >= ${threshold}
        OR word_similarity(${trgmQuery}::text, COALESCE(first_author, '')) >= ${threshold}
      )
    ORDER BY GREATEST(
      word_similarity(${trgmQuery}::text, COALESCE(title, '')),
      word_similarity(${trgmQuery}::text, COALESCE(first_author, ''))
    ) DESC, created_at DESC, id DESC
    LIMIT ${limit + 1}
  `;
}

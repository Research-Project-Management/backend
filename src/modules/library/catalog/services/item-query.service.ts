import {
  Injectable,
  Logger,
  Optional,
  ForbiddenException,
} from '@nestjs/common';
import { QueryRepository } from '@/modules/library/catalog/repositories/query.repository';
import { RedisCacheService } from '@/core';
import {
  normalizeProjectSpaceId,
  libraryConfig,
  ItemsMapper,
  SingleFlightCoalescer,
} from '@/modules/library/core';
import { LIBRARY_REDIS_KEYS } from '@/modules/library/core/config/library.config';
import { CursorPaginatedResult } from '@/modules/library/catalog/dto/items.dto';
import {
  QualityAuditCandidateItem,
  DuplicateCandidateItem,
  ItemDetail,
} from '@/modules/library/core/types/bibliographic.types';
import { AccessService, Permission } from '@/modules/project/project/access';
import {
  asRecord,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

export interface LibraryPermissionsContract {
  canRead: boolean;
  canCreateItem: boolean;
  canEditItem: boolean;
  canDeleteItem: boolean;
  canPurgeItem: boolean;
  canManageCollections: boolean;
  canImport: boolean;
  canExport: boolean;
  canAnnotate: boolean;
}

export interface LibraryScopeAccessContract {
  scope: 'personal' | 'project';
  role: 'owner' | 'coordinator' | 'contributor' | 'reviewer';
  permissions: LibraryPermissionsContract;
}

const PERSONAL_LIBRARY_PERMISSIONS: LibraryPermissionsContract = {
  canRead: true,
  canCreateItem: true,
  canEditItem: true,
  canDeleteItem: true,
  canPurgeItem: true,
  canManageCollections: true,
  canImport: true,
  canExport: true,
  canAnnotate: true,
};

const PERM_ENTRIES: ReadonlyArray<readonly [Permission, number]> = [
  [Permission.LIBRARY_READ, 1 << 0],
  [Permission.LIBRARY_UPLOAD, 1 << 1],
  [Permission.LIBRARY_UPDATE, 1 << 2],
  [Permission.LIBRARY_DELETE, 1 << 3],
  [Permission.LIBRARY_EXPORT, 1 << 4],
  [Permission.LIBRARY_ANNOTATE, 1 << 5],
];

const PERM_BIT: Readonly<Record<string, number>> =
  Object.fromEntries(PERM_ENTRIES);

function normalizeProjectRole(
  role: string,
): 'owner' | 'coordinator' | 'contributor' | 'reviewer' {
  const lower = role.toLowerCase();
  if (
    lower === 'owner' ||
    lower === 'coordinator' ||
    lower === 'contributor' ||
    lower === 'reviewer'
  ) {
    return lower;
  }
  return 'reviewer';
}

const ROLE_PERM_MASK: Readonly<
  Record<'owner' | 'coordinator' | 'contributor' | 'reviewer', number>
> = {
  reviewer:
    PERM_BIT[Permission.LIBRARY_READ] |
    PERM_BIT[Permission.LIBRARY_EXPORT] |
    PERM_BIT[Permission.LIBRARY_ANNOTATE],
  contributor:
    PERM_BIT[Permission.LIBRARY_READ] |
    PERM_BIT[Permission.LIBRARY_UPLOAD] |
    PERM_BIT[Permission.LIBRARY_UPDATE] |
    PERM_BIT[Permission.LIBRARY_EXPORT] |
    PERM_BIT[Permission.LIBRARY_ANNOTATE],
  coordinator:
    PERM_BIT[Permission.LIBRARY_READ] |
    PERM_BIT[Permission.LIBRARY_UPLOAD] |
    PERM_BIT[Permission.LIBRARY_UPDATE] |
    PERM_BIT[Permission.LIBRARY_DELETE] |
    PERM_BIT[Permission.LIBRARY_EXPORT] |
    PERM_BIT[Permission.LIBRARY_ANNOTATE],
  owner:
    PERM_BIT[Permission.LIBRARY_READ] |
    PERM_BIT[Permission.LIBRARY_UPLOAD] |
    PERM_BIT[Permission.LIBRARY_UPDATE] |
    PERM_BIT[Permission.LIBRARY_DELETE] |
    PERM_BIT[Permission.LIBRARY_EXPORT] |
    PERM_BIT[Permission.LIBRARY_ANNOTATE],
};

const applyJitter = (ttl: number): number =>
  libraryConfig().app.isTest
    ? ttl
    : Math.max(1, Math.floor(ttl * (0.9 + Math.random() * 0.2)));

/**
 * ItemQueryService — Dedicated Domain Service for Item Information Retrieval.
 */
@Injectable()
export class ItemQueryService {
  private readonly logger = new Logger(ItemQueryService.name);
  private readonly singleFlight = new SingleFlightCoalescer();

  constructor(
    private readonly queryRepo: QueryRepository,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly accessService?: AccessService,
  ) {}

  private mapFlattenedState<T extends Record<string, unknown>>(
    item: T,
    userId?: string,
  ):
    | (T & { readStatus: string; rating: number; lastReadAt: string | null })
    | null {
    return ItemsMapper.mapFlattenedState(item, userId);
  }

  /**
   * Computes authoritative Library permissions and role for a given user and scope (Personal or Project).
   * Respects both role baseline and per-member permissionOverrides when AccessService is present.
   */
  async getPermissions(
    userId: string,
    projectId?: string,
    accessHint?: {
      role?: string;
      permissionOverrides?: Record<string, boolean> | null;
      effectivePermissions?: readonly string[];
    },
  ): Promise<LibraryScopeAccessContract> {
    const validProjectId = normalizeProjectSpaceId(projectId, userId);

    if (!validProjectId) {
      return {
        scope: 'personal',
        role: 'owner',
        permissions: { ...PERSONAL_LIBRARY_PERMISSIONS },
      };
    }
    projectId = validProjectId;

    let resolvedRole: string | null = accessHint?.role ?? null;
    let overrides: Record<string, boolean> | null | undefined =
      accessHint?.permissionOverrides;
    let effectivePerms: readonly string[] | undefined =
      accessHint?.effectivePermissions;

    if (!resolvedRole && this.accessService?.getMemberAccessContext) {
      try {
        const ctx = await this.accessService.getMemberAccessContext(
          projectId,
          userId,
        );
        if (ctx) {
          resolvedRole = ctx.role;
          overrides = ctx.permissionOverrides;
          effectivePerms = ctx.effectivePermissions;
        }
      } catch {
        // Fallback to repository lookup
      }
    }

    if (
      !resolvedRole &&
      typeof this.queryRepo?.getProjectMemberRole === 'function'
    ) {
      try {
        const memberRole = await this.queryRepo.getProjectMemberRole(
          userId,
          projectId,
        );
        if (memberRole !== undefined) {
          resolvedRole = memberRole;
        }
      } catch {
        resolvedRole = null;
      }
    }

    if (!resolvedRole) {
      return {
        scope: 'project',
        role: 'reviewer',
        permissions: {
          canRead: false,
          canCreateItem: false,
          canEditItem: false,
          canDeleteItem: false,
          canPurgeItem: false,
          canManageCollections: false,
          canImport: false,
          canExport: false,
          canAnnotate: false,
        },
      };
    }

    const normalizedRole = normalizeProjectRole(resolvedRole);

    let mask: number;
    if (normalizedRole === 'owner') {
      mask = ROLE_PERM_MASK.owner;
    } else {
      if (Array.isArray(effectivePerms)) {
        mask = 0;
        for (const p of effectivePerms) {
          mask |= PERM_BIT[p] ?? 0;
        }
      } else if (this.accessService?.hasPermission) {
        mask = 0;
        for (const [perm, bit] of PERM_ENTRIES) {
          if (
            this.accessService.hasPermission(normalizedRole, perm, overrides)
          ) {
            mask |= bit;
          }
        }
      } else {
        mask = ROLE_PERM_MASK[normalizedRole] ?? ROLE_PERM_MASK.reviewer;
      }

      if (overrides) {
        for (const [perm, bit] of PERM_ENTRIES) {
          if (typeof overrides[perm] === 'boolean') {
            mask = overrides[perm] ? mask | bit : mask & ~bit;
          }
        }
      }
    }

    const canRead = (mask & PERM_BIT[Permission.LIBRARY_READ]) !== 0;
    const canUpload = (mask & PERM_BIT[Permission.LIBRARY_UPLOAD]) !== 0;
    const canUpdate = (mask & PERM_BIT[Permission.LIBRARY_UPDATE]) !== 0;
    const canPurge = (mask & PERM_BIT[Permission.LIBRARY_DELETE]) !== 0;
    const canExport = (mask & PERM_BIT[Permission.LIBRARY_EXPORT]) !== 0;
    const canAnnotate = (mask & PERM_BIT[Permission.LIBRARY_ANNOTATE]) !== 0;

    return {
      scope: 'project',
      role: normalizedRole,
      permissions: {
        canRead,
        canCreateItem: canUpload,
        canEditItem: canUpdate,
        canDeleteItem: canPurge || canUpdate,
        canPurgeItem: canPurge,
        canManageCollections: canUpdate,
        canImport: canUpload,
        canExport,
        canAnnotate,
      },
    };
  }

  /**
   * Retrieves high-performance aggregated system counts (unfiled, starred, trash, total, itemTypes)
   * and authoritative scope permissions for fast sidebar rendering without downloading item arrays.
   */
  async getCounts(
    userId: string,
    projectId?: string,
    accessHint?: {
      role?: string;
      permissionOverrides?: Record<string, boolean> | null;
      effectivePermissions?: readonly string[];
    },
  ): Promise<{
    total: number;
    unfiled: number;
    starred: number;
    trash: number;
    itemTypes: Record<string, number>;
    role: 'owner' | 'coordinator' | 'contributor' | 'reviewer';
    permissions: LibraryPermissionsContract;
  }> {
    const validProjectId = normalizeProjectSpaceId(projectId, userId);
    const cacheKey = LIBRARY_REDIS_KEYS.counts(userId, projectId);

    const fetchProjectSharedCounts = async () => {
      const [unfiled, trash, rawItemTypes] = await Promise.all([
        this.queryRepo.count(userId, { view: 'unfiled', projectId }),
        this.queryRepo.count(userId, { view: 'trash', projectId }),
        this.queryRepo.countByItemType?.(userId, projectId),
      ]);
      const itemTypes = rawItemTypes || {};
      const typeCounts = Object.values(itemTypes);
      const total =
        rawItemTypes !== undefined && rawItemTypes !== null
          ? typeCounts.reduce((acc, count) => acc + count, 0)
          : await this.queryRepo.count(userId, { view: 'all', projectId });
      return {
        total,
        unfiled,
        trash,
        itemTypes,
      };
    };

    const fetchCountsData = async () => {
      if (validProjectId) {
        const sharedProjectKey = LIBRARY_REDIS_KEYS.counts(
          `proj:${validProjectId}`,
        );
        const [sharedCounts, starred] = await Promise.all([
          this.singleFlight.execute(sharedProjectKey, fetchProjectSharedCounts),
          this.queryRepo.count(userId, { view: 'starred', projectId }),
        ]);
        return {
          ...sharedCounts,
          starred,
        };
      }

      const [sharedCounts, starred] = await Promise.all([
        fetchProjectSharedCounts(),
        this.queryRepo.count(userId, { view: 'starred', projectId }),
      ]);
      return {
        ...sharedCounts,
        starred,
      };
    };

    const [countsData, accessContract] = await Promise.all([
      this.singleFlight.execute(cacheKey, () =>
        this.cache
          ? this.cache.wrap(cacheKey, fetchCountsData, applyJitter(15))
          : fetchCountsData(),
      ),
      this.getPermissions(userId, projectId, accessHint),
    ]);

    return {
      ...countsData,
      itemTypes: countsData.itemTypes || {},
      role: accessContract.role,
      permissions: accessContract.permissions,
    };
  }

  async getItem(userId: string, id: string, projectId?: string) {
    const validProjectId = normalizeProjectSpaceId(projectId, userId);
    const cacheKey = validProjectId
      ? `${LIBRARY_REDIS_KEYS.item(id)}:u:${userId}`
      : LIBRARY_REDIS_KEYS.item(id);
    const fetchRaw = () => this.queryRepo.findById(userId, id, validProjectId);

    let item: ItemDetail | Record<string, unknown> | null = null;

    if (this.cache) {
      try {
        const cached = await this.cache.get<
          ItemDetail | Record<string, unknown>
        >(cacheKey);
        if (cached) {
          const cachedRec = asRecord(cached);
          const cachedSpaceId = getStringField(cachedRec, 'spaceId');
          const isOwner = cachedSpaceId
            ? cachedSpaceId === userId
            : cached.userId === userId && !cached.projectId;
          const isProjectMatch = Boolean(
            validProjectId &&
            (cachedSpaceId === validProjectId ||
              cached.projectId === validProjectId),
          );
          if (isOwner || isProjectMatch) {
            const cachedStates = Array.isArray(cachedRec.states)
              ? cachedRec.states.filter(isRecord)
              : null;
            const hasMatchingUserState =
              !cachedStates ||
              cachedStates.length === 0 ||
              cachedStates.some((s) => {
                const stateUserId = getStringField(s, 'userId');
                return !stateUserId || stateUserId === userId;
              });
            if (hasMatchingUserState) {
              if (cachedStates !== null || cachedRec.readStatus !== undefined) {
                return this.mapFlattenedState(cached, userId);
              }
              return cached;
            }
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Cache lookup error for ${cacheKey}: ${msg}`);
      }

      item = await this.singleFlight.execute(cacheKey, async () => {
        const fetched = await fetchRaw();
        if (fetched && this.cache) {
          const itemTtl = applyJitter(300);
          await this.cache
            .set(cacheKey, fetched, itemTtl)
            .catch(() => undefined);
        }
        return fetched;
      });
    } else {
      item = await this.singleFlight.execute(cacheKey, fetchRaw);
    }

    if (!item) return null;

    const itemRec = asRecord(item);
    const itemSpaceId = getStringField(itemRec, 'spaceId');
    const isAuthorized = validProjectId
      ? itemSpaceId === validProjectId || item.projectId === validProjectId
      : itemSpaceId
        ? itemSpaceId === userId
        : item.userId === userId && !item.projectId;
    if (!isAuthorized) {
      return null;
    }

    return this.mapFlattenedState(item, userId);
  }

  async listItems(
    userId: string,
    options: {
      view?:
        | 'all'
        | 'recent'
        | 'unfiled'
        | 'trash'
        | 'my-publications'
        | 'publications'
        | 'starred'
        | 'retracted';
      collectionId?: string;
      collectionIds?: string[];
      includeSubcollections?: boolean;
      recursive?: boolean;
      tagId?: string;
      tag?: string;
      search?: string;
      searchMode?:
        'title_creator_year' | 'fields_tags' | 'everything' | (string & {});
      limit?: number;
      cursor?: string;
      page?: number;
      orderBy?: string;
      orderDirection?: 'asc' | 'desc';
      itemType?: string;
      type?: string;
      fromYear?: number;
      toYear?: number;
      readStatus?: string;
      hasFile?: boolean;
      hasNotes?: boolean;
      projectId?: string;
      include?: string;
      fields?: string;
      includeNotes?: boolean;
      isRetracted?: boolean;
      onlyFlagged?: boolean;
      checkInProjectId?: string;
      ids?: string[];
    },
  ): Promise<CursorPaginatedResult<ItemDetail | Record<string, unknown>>> {
    const limit = Math.min(options.limit ?? 50, 1000);
    const validProjectId = normalizeProjectSpaceId(options.projectId);
    const validCheckInProjectId = normalizeProjectSpaceId(
      options.checkInProjectId,
    );
    const scopeKey = validProjectId ? `proj:${validProjectId}` : userId;
    const canCache =
      !options.search && !options.cursor && !validCheckInProjectId;
    const extraCacheParts = [
      validProjectId ? `u=${userId}` : '',
      options.page !== undefined && options.page > 1 ? `p=${options.page}` : '',
      options.orderBy ? `ob=${options.orderBy}` : '',
      options.orderDirection ? `od=${options.orderDirection}` : '',
      options.itemType || options.type
        ? `it=${options.itemType || options.type}`
        : '',
      options.fromYear !== undefined ? `fy=${options.fromYear}` : '',
      options.toYear !== undefined ? `ty=${options.toYear}` : '',
      options.readStatus ? `rs=${options.readStatus}` : '',
      options.hasFile !== undefined ? `hf=${options.hasFile}` : '',
      options.hasNotes !== undefined ? `hn=${options.hasNotes}` : '',
      options.tag ? `t=${options.tag}` : '',
      options.collectionIds?.length
        ? `cids=${options.collectionIds.join(',')}`
        : '',
      options.ids?.length ? `ids=${[...options.ids].sort().join(',')}` : '',
      options.includeSubcollections !== undefined
        ? `sub=${options.includeSubcollections}`
        : '',
      options.recursive !== undefined ? `rec=${options.recursive}` : '',
      options.fields ? `f=${options.fields}` : '',
      options.onlyFlagged !== undefined ? `of=${options.onlyFlagged}` : '',
      options.isRetracted !== undefined ? `ir=${options.isRetracted}` : '',
      options.includeNotes !== undefined ? `in=${options.includeNotes}` : '',
      options.include ? `inc=${options.include}` : '',
    ]
      .filter(Boolean)
      .join(':');
    const baseCacheSuffix = `${options.view || 'all'}:${options.collectionId || ''}:${options.tagId || ''}:${limit}`;
    const version =
      canCache && this.cache
        ? await this.cache
            .get<number | string>(LIBRARY_REDIS_KEYS.scopeVersion(scopeKey))
            .then((v) => (v !== null && v !== undefined ? Number(v) : 0))
            .catch(() => 0)
        : 0;
    const cacheKey = canCache
      ? LIBRARY_REDIS_KEYS.itemsList(
          scopeKey,
          extraCacheParts
            ? `${baseCacheSuffix}:${extraCacheParts}`
            : baseCacheSuffix,
          version,
        )
      : null;

    if (canCache && cacheKey && this.cache) {
      try {
        const cached =
          await this.cache.get<
            CursorPaginatedResult<ItemDetail | Record<string, unknown>>
          >(cacheKey);
        if (cached) {
          return cached;
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Cache lookup error for ${cacheKey}: ${message}`);
      }
    }

    const executeListQuery = async (): Promise<
      CursorPaginatedResult<ItemDetail | Record<string, unknown>>
    > => {
      const preResolvedCollectionIds =
        options.collectionId &&
        (!options.collectionIds || options.collectionIds.length === 0)
          ? await this.queryRepo.resolveTargetCollectionIds?.(userId, options)
          : undefined;

      const queryOptions = {
        ...options,
        userId,
        ...(preResolvedCollectionIds
          ? { targetCollectionIds: preResolvedCollectionIds }
          : {}),
      };
      const isInitialPage =
        !options.cursor && (!options.page || options.page === 1);
      const shouldCount = isInitialPage;
      const [totalCount, rawItems] = await Promise.all([
        shouldCount
          ? this.queryRepo.count(userId, queryOptions)
          : Promise.resolve(undefined),
        this.queryRepo.findMany(userId, {
          ...queryOptions,
          limit,
        }),
      ]);

      let hasNextPage = false;
      let nextCursor: string | undefined;

      if (rawItems.length > limit) {
        hasNextPage = true;
        rawItems.pop();
        nextCursor = rawItems[rawItems.length - 1]?.id;
      }

      let items = rawItems
        .slice(0, limit)
        .map((it) => this.mapFlattenedState(it, userId))
        .filter((it): it is NonNullable<typeof it> => it !== null);

      if (validCheckInProjectId && items.length > 0) {
        const memberRole = await this.queryRepo.getProjectMemberRole(
          userId,
          validCheckInProjectId,
        );
        if (!memberRole) {
          throw new ForbiddenException(
            `Access to project '${validCheckInProjectId}' denied`,
          );
        }
        const existingInProject = await this.queryRepo.findDuplicatesInProject(
          validCheckInProjectId,
          items.map((it) => ({
            doi: typeof it.doi === 'string' ? it.doi : null,
            citationKey:
              typeof it.citationKey === 'string' ? it.citationKey : null,
            title: typeof it.title === 'string' ? it.title : null,
          })),
        );
        const existingDois = new Set(
          (existingInProject || [])
            .map((e) => e.doi?.trim().toLowerCase())
            .filter((v): v is string => Boolean(v)),
        );
        const existingCitationKeys = new Set(
          (existingInProject || [])
            .map((e) => e.citationKey?.trim().toLowerCase())
            .filter((v): v is string => Boolean(v)),
        );
        const existingTitles = new Set(
          (existingInProject || [])
            .map((e) => e.title?.trim().toLowerCase())
            .filter((v): v is string => Boolean(v)),
        );

        items = items.map((it) => {
          const doi =
            typeof it.doi === 'string' ? it.doi.trim().toLowerCase() : '';
          const ck =
            typeof it.citationKey === 'string'
              ? it.citationKey.trim().toLowerCase()
              : '';
          const title =
            typeof it.title === 'string' ? it.title.trim().toLowerCase() : '';
          const alreadyInProject =
            Boolean(doi && existingDois.has(doi)) ||
            Boolean(ck && existingCitationKeys.has(ck)) ||
            Boolean(title && existingTitles.has(title));
          return {
            ...it,
            alreadyInProject,
          };
        });
      }

      const result: CursorPaginatedResult<
        ItemDetail | Record<string, unknown>
      > = {
        items,
        meta: {
          cursor: nextCursor,
          hasNextPage,
          totalCount,
        },
      };

      if (canCache && cacheKey && this.cache) {
        try {
          const listTtl = applyJitter(60);
          await this.cache.set(cacheKey, result, listTtl);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.debug(`Cache set error for ${cacheKey}: ${message}`);
        }
      }

      return result;
    };

    if (canCache && cacheKey) {
      return this.singleFlight.execute(cacheKey, executeListQuery);
    }

    return executeListQuery();
  }

  async getItemSnapshot(
    userId: string,
    itemId: string,
    projectId?: string | null,
  ) {
    return this.queryRepo.getItemSnapshot(userId, itemId, undefined, projectId);
  }

  async getItemSnapshots(
    userId: string,
    itemIds: string[],
    projectId?: string | null,
  ) {
    return this.queryRepo.getItemSnapshots(
      userId,
      itemIds,
      undefined,
      projectId,
    );
  }

  // IItemExistencePort Implementation
  async exists(
    userId: string,
    itemId: string,
    projectId?: string,
  ): Promise<boolean> {
    return this.queryRepo.exists(userId, itemId, undefined, projectId);
  }

  async assertExists(
    userId: string,
    itemId: string,
    projectId?: string,
  ): Promise<void> {
    return this.queryRepo.assertExists(userId, itemId, undefined, projectId);
  }

  async existMany(
    userId: string,
    itemIds: string[],
    projectId?: string,
  ): Promise<Map<string, boolean>> {
    return this.queryRepo.existMany(userId, itemIds, undefined, projectId);
  }

  // IItemReadPort Implementation
  async findById(userId: string, itemId: string, projectId?: string) {
    return this.queryRepo.findById(userId, itemId, projectId);
  }

  async findByIds(
    userId: string,
    itemIds: string[],
    projectId?: string,
    options?: { includeContent?: boolean },
  ) {
    return options?.includeContent !== undefined
      ? this.queryRepo.findByIds(
          userId,
          itemIds,
          projectId,
          undefined,
          options.includeContent,
        )
      : this.queryRepo.findByIds(userId, itemIds, projectId);
  }

  async findByDoi(userId: string, doi: string, projectId?: string) {
    return this.queryRepo.findByDoi(userId, doi, projectId);
  }

  async findSummaryById(userId: string, itemId: string, projectId?: string) {
    return this.queryRepo.findSummaryById(userId, itemId, undefined, projectId);
  }

  async findSummariesByIds(
    userId: string,
    itemIds: string[],
    projectId?: string,
  ) {
    return projectId !== undefined
      ? this.queryRepo.findSummariesByIds(userId, itemIds, projectId)
      : this.queryRepo.findSummariesByIds(userId, itemIds);
  }

  async findQualityAuditItems(
    userId?: string,
    limit?: number,
    projectId?: string,
  ): Promise<QualityAuditCandidateItem[]> {
    return await this.queryRepo.findQualityAuditItems(userId, limit, projectId);
  }

  async findDuplicateCandidateItems(
    userId?: string,
    limit?: number,
    projectId?: string,
  ): Promise<DuplicateCandidateItem[]> {
    const rows = await this.queryRepo.findDuplicateCandidateItems(
      userId,
      limit,
      projectId,
    );
    return rows.map((row) => ({
      ...row,
      metadata: isRecord(row.metadata) ? row.metadata : null,
    }));
  }

  async count(
    userId: string,
    options?: Record<string, unknown>,
  ): Promise<number> {
    return this.queryRepo.count(userId, options || { view: 'all' });
  }

  async findMany(
    userId: string,
    options?: Record<string, unknown>,
  ): Promise<ItemDetail[]> {
    return await this.queryRepo.findMany(userId, options || {});
  }

  async findMatchCandidates(
    scope: { userId?: string; projectId?: string | null },
    criteria: {
      doi?: string | null;
      arxivId?: string | null;
      pmid?: string | null;
      isbn?: string | null;
      year?: number | null;
      titleWords?: string[];
      titlePrefix?: string;
    },
  ) {
    return this.queryRepo.findMatchCandidates(scope, criteria);
  }
}

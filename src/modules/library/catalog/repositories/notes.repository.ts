import { Prisma, ReadStatus, Annotation } from '@prisma/client';
import { isUuid, PrismaService } from '@/core';
import {
  normalizeProjectSpaceId,
  resolveSpaceId,
  SearchQueryEngine,
  ScopeSpecification,
  ActiveItemsSpecification,
  TrashItemsSpecification,
  ItemTypeSpecification,
  YearRangeSpecification,
  CollectionSpecification,
  TagSpecification,
  TagNamesSpecification,
  CompositeSpecification,
  AndSpecification,
  OrSpecification,
  NotSpecification,
  type ISpecification,
  syncItemDenormalizedCountsInClient,
} from '@/modules/library/core';
import { Injectable, NotFoundException } from '@nestjs/common';
import { VersionMismatchException } from '@/modules/library/core/errors/domain.exception';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';
import {
  buildTipTapDocFromText,
  extractPlainTextFromTipTap,
} from '@/modules/library/core/domain/renamer.domain';
import {
  CreateNoteData,
  UpdateNoteData,
} from '@/modules/library/catalog/types/catalog.types';
import { toInputJsonValue } from '../mappers/prisma-json.mapper';

export {
  ScopeSpecification,
  ActiveItemsSpecification,
  TrashItemsSpecification,
  ItemTypeSpecification,
  YearRangeSpecification,
  CollectionSpecification,
  TagSpecification,
  TagNamesSpecification,
  CompositeSpecification,
  AndSpecification,
  OrSpecification,
  NotSpecification,
  isUuid,
};

export interface ItemFilterOptions {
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
  targetCollectionIds?: string[];
  tagId?: string;
  tag?: string;
  search?: string;
  hasFile?: boolean;
  hasNotes?: boolean;
  isRetracted?: boolean;
  onlyFlagged?: boolean;
  projectId?: string;
  itemType?: string;
  type?: string;
  fromYear?: number;
  toYear?: number;
  readStatus?: string;
  searchMode?:
    'title_creator_year' | 'fields_tags' | 'everything' | (string & {});
  userId?: string;
  ids?: string[];
}

/**
 * Constructs comprehensive search filters covering bibliographic fields:
 * - 'title_creator_year': title, year, and contributor names
 * - 'fields_tags': all bibliographic fields + tags
 * - 'everything' (default): all bibliographic fields + tags + notes + attachments + fulltext
 */
function buildItemSearchCondition(
  search: string,
  searchMode?: string,
): Prisma.LibraryItemWhereInput[] {
  const effectiveMode =
    searchMode === 'title_creator_year'
      ? 'title_creator_year'
      : searchMode === 'everything'
        ? 'everything'
        : 'fields_tags';
  return SearchQueryEngine.buildComprehensiveItemSearchClauses(
    search,
    effectiveMode,
  );
}

class ItemWhereSpecification extends CompositeSpecification<
  Record<string, unknown>,
  Prisma.LibraryItemWhereInput
> {
  constructor(
    private readonly clause: Prisma.LibraryItemWhereInput,
    private readonly predicate?: (item: Record<string, unknown>) => boolean,
  ) {
    super();
  }

  toPrismaWhere(): Prisma.LibraryItemWhereInput {
    return this.clause;
  }

  isSatisfiedBy(item: Record<string, unknown>): boolean {
    return this.predicate ? this.predicate(item) : true;
  }
}

function composeAndSpecifications(
  specs: ItemWhereSpecification[],
): Prisma.LibraryItemWhereInput[] {
  if (specs.length === 0) return [];
  if (specs.length === 1) return [specs[0].toPrismaWhere()];
  let combinedSpec: ISpecification<
    Record<string, unknown>,
    Prisma.LibraryItemWhereInput
  > = specs[0];
  for (let i = 1; i < specs.length; i += 1) {
    combinedSpec = new AndSpecification(combinedSpec, specs[i]);
  }
  const combined = combinedSpec.toPrismaWhere();
  if (combined && Array.isArray(combined.AND)) {
    return combined.AND;
  }
  return [combined];
}

/**
 * Builds a shared CatalogItem WHERE clause from the common filter options.
 * Uses CompositeSpecification / AndSpecification so multiple tag or state predicates
 * compose into `{ AND: [...] }` without overwriting each other.
 */
export function buildItemWhereClause(
  userId: string,
  options: ItemFilterOptions,
): Prisma.LibraryItemWhereInput {
  const view = options.view ?? 'all';
  const validProjectId = normalizeProjectSpaceId(options.projectId);
  const scopeSpec = new ScopeSpecification(
    userId,
    validProjectId && isUuid(validProjectId) ? validProjectId : null,
  );
  const where: Prisma.LibraryItemWhereInput = {
    ...scopeSpec.toPrismaWhere(),
  };

  const andSpecs: ItemWhereSpecification[] = [];
  const stateSpecs: ItemWhereSpecification[] = [];
  const tagSpecs: ItemWhereSpecification[] = [];

  if (options.ids && options.ids.length > 0) {
    const validIds = options.ids.filter(isUuid);
    if (validIds.length > 0) {
      andSpecs.push(
        new ItemWhereSpecification({
          id: { in: validIds },
        }),
      );
    }
  }

  if (view === 'trash') {
    where.deletedAt = { not: null };
  } else {
    where.deletedAt = null;
    if (view === 'unfiled') {
      where.collectionItems = { none: { collection: { deletedAt: null } } };
    } else if (view === 'my-publications' || view === 'publications') {
      if (validProjectId && isUuid(validProjectId)) {
        andSpecs.push(
          new ItemWhereSpecification({
            publications: { some: { userId } },
          }),
        );
      } else {
        andSpecs.push(
          new ItemWhereSpecification({
            OR: [
              { metadata: { path: ['isMyPublication'], equals: true } },
              { publications: { some: { userId } } },
            ],
          }),
        );
      }
    } else if (view === 'starred') {
      stateSpecs.push(
        new ItemWhereSpecification({
          states: { some: { userId, isStarred: true } },
        }),
      );
    } else if (view === 'retracted') {
      andSpecs.push(
        new ItemWhereSpecification({
          OR: [
            { isRetracted: true },
            { metadata: { path: ['isRetracted'], equals: true } },
          ],
        }),
      );
    }
  }

  if (options.isRetracted !== undefined && view !== 'retracted') {
    if (options.isRetracted) {
      andSpecs.push(
        new ItemWhereSpecification({
          OR: [
            { isRetracted: true },
            { metadata: { path: ['isRetracted'], equals: true } },
          ],
        }),
      );
    } else {
      andSpecs.push(
        new ItemWhereSpecification({
          NOT: {
            OR: [
              { isRetracted: true },
              { metadata: { path: ['isRetracted'], equals: true } },
            ],
          },
        }),
      );
    }
  }

  if (options.onlyFlagged) {
    stateSpecs.push(
      new ItemWhereSpecification({
        states: {
          some: {
            userId,
            isStarred: true,
          },
        },
      }),
    );
  }

  if (options.hasFile !== undefined) {
    where.hasFile = options.hasFile;
  }

  if (options.hasNotes !== undefined) {
    if (options.hasNotes) {
      where.noteCount = { gt: 0 };
    } else {
      where.noteCount = 0;
    }
  }

  const targetCollectionIds =
    options.targetCollectionIds || options.collectionIds;
  if (targetCollectionIds && targetCollectionIds.length > 0) {
    where.collectionItems = new CollectionSpecification(
      targetCollectionIds,
    ).toPrismaWhere().collectionItems;
  } else if (options.collectionId) {
    where.collectionItems = new CollectionSpecification(
      options.collectionId,
    ).toPrismaWhere().collectionItems;
  }

  if (options.tagId) {
    tagSpecs.push(
      new ItemWhereSpecification(
        new TagSpecification(options.tagId).toPrismaWhere(),
      ),
    );
  }

  if (options.tag) {
    const tagNamesWhere = new TagNamesSpecification(
      options.tag,
    ).toPrismaWhere();
    if (tagNamesWhere.itemTags) {
      tagSpecs.push(new ItemWhereSpecification(tagNamesWhere));
    }
  }

  if (tagSpecs.length === 1) {
    where.itemTags = tagSpecs[0].toPrismaWhere().itemTags;
  } else if (tagSpecs.length > 1) {
    andSpecs.push(...tagSpecs);
  }

  const itemType = options.itemType || options.type;
  if (itemType) {
    const itemTypeWhere = new ItemTypeSpecification(itemType).toPrismaWhere();
    if (itemTypeWhere.itemType !== undefined) {
      where.itemType = itemTypeWhere.itemType;
    }
  }

  if (options.fromYear !== undefined || options.toYear !== undefined) {
    where.year = new YearRangeSpecification(
      options.fromYear,
      options.toYear,
    ).toPrismaWhere().year;
  }

  if (options.readStatus && options.readStatus !== 'all') {
    const isReadStatus = (s: string): s is ReadStatus =>
      s === ReadStatus.unread ||
      s === ReadStatus.reading ||
      s === ReadStatus.completed;
    const statuses = options.readStatus
      .split(',')
      .map((s) => (s.trim() === 'read' ? 'completed' : s.trim()))
      .filter(isReadStatus);
    if (statuses.length > 0) {
      if (statuses.includes('unread')) {
        andSpecs.push(
          new ItemWhereSpecification({
            OR: [
              { states: { none: { userId } } },
              {
                states: {
                  some: {
                    userId,
                    readStatus:
                      statuses.length > 1 ? { in: statuses } : 'unread',
                  },
                },
              },
            ],
          }),
        );
      } else {
        stateSpecs.push(
          new ItemWhereSpecification({
            states: {
              some: {
                userId,
                readStatus:
                  statuses.length > 1 ? { in: statuses } : statuses[0],
              },
            },
          }),
        );
      }
    }
  }

  if (stateSpecs.length === 1) {
    where.states = stateSpecs[0].toPrismaWhere().states;
  } else if (stateSpecs.length > 1) {
    andSpecs.push(...stateSpecs);
  }

  if (options.search) {
    andSpecs.push(
      new ItemWhereSpecification({
        OR: buildItemSearchCondition(options.search, options.searchMode),
      }),
    );
  }

  const andConditions = composeAndSpecifications(andSpecs);
  if (andConditions.length > 0) {
    where.AND = andConditions;
  }

  return where;
}

export type { CreateNoteData, UpdateNoteData };

@Injectable()
export class NotesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private getClient(tx?: Prisma.TransactionClient) {
    return tx ?? this.prisma;
  }

  private buildScopeWhere(userId: string, projectId?: string) {
    const validProjectId = normalizeProjectSpaceId(projectId);
    return {
      spaceId: resolveSpaceId({
        userId,
        projectId:
          validProjectId && isUuid(validProjectId) ? validProjectId : null,
      }),
    };
  }

  async findMany(
    userId: string,
    itemId?: string,
    projectId?: string,
    tx?: Prisma.TransactionClient,
    limit?: number,
  ) {
    const client = this.getClient(tx);
    const where: Prisma.LibraryNoteWhereInput = {
      ...this.buildScopeWhere(userId, projectId),
      ...(itemId !== undefined ? { itemId } : {}),
      deletedAt: null,
    };

    return client.libraryNote.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: limit ?? 500,
    });
  }

  async findById(
    userId: string,
    id: string,
    tx?: Prisma.TransactionClient,
    projectId?: string,
  ) {
    const client = this.getClient(tx);
    const scopeWhere = this.buildScopeWhere(userId, projectId);
    return client.libraryNote.findFirst({
      where: { id, ...scopeWhere, deletedAt: null },
    });
  }

  async syncItemNoteCount(
    itemId: string | null | undefined,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!itemId || !isUuid(itemId)) return;
    await syncItemDenormalizedCountsInClient(this.getClient(tx), itemId, {
      notes: true,
    });
  }

  async create(
    userId: string,
    data: CreateNoteData,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    const effectiveProjectId = normalizeProjectSpaceId(data.projectId) ?? null;
    let resolvedSpaceId = resolveSpaceId({
      userId,
      projectId: effectiveProjectId,
    });

    if (data.itemId) {
      const parentItem = await client.libraryItem.findFirst({
        where: { id: data.itemId, spaceId: resolvedSpaceId, deletedAt: null },
        select: { id: true, spaceId: true },
      });
      if (!parentItem) {
        throw new NotFoundException(
          `Target item ${data.itemId} not found or has been deleted`,
        );
      }
      if (parentItem.spaceId) {
        resolvedSpaceId = parentItem.spaceId;
      }
    }
    const effectiveContentMd =
      data.contentMd !== undefined && data.contentMd !== ''
        ? data.contentMd
        : data.contentJson !== undefined && data.contentJson !== null
          ? extractPlainTextFromTipTap(data.contentJson)
          : (data.contentMd ?? '');
    const created = await client.libraryNote.create({
      data: {
        spaceId: resolvedSpaceId,
        itemId: data.itemId ?? null,
        title: data.title ?? 'Untitled Note',
        contentJson:
          data.contentJson !== undefined && data.contentJson !== null
            ? toInputJsonValue(data.contentJson)
            : toInputJsonValue(buildTipTapDocFromText(effectiveContentMd)),
        contentMd: effectiveContentMd,
        tags: data.tags
          ? normalizeTags(data.tags, { allowManualAcademicTerms: true })
          : [],
        createdById: data.createdById || userId,
        version: 1,
      },
    });
    await this.syncItemNoteCount(created.itemId ?? data.itemId, tx);
    return created;
  }

  async update(
    userId: string,
    id: string,
    expectedVersion: number | undefined,
    data: UpdateNoteData,
    tx?: Prisma.TransactionClient,
    projectId?: string,
  ) {
    const client = this.getClient(tx);
    const scopeWhere = this.buildScopeWhere(userId, projectId);
    const existing = await client.libraryNote.findFirst({
      where: { id, ...scopeWhere, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException(`Note ${id} not found`);
    }

    const effectiveExpectedVersion = expectedVersion ?? data?.expectedVersion;
    const validUpdatedById = isUuid(userId) ? userId : undefined;
    const resolvedContentMd =
      data.contentMd !== undefined
        ? data.contentMd
        : data.contentJson !== undefined
          ? data.contentJson !== null
            ? extractPlainTextFromTipTap(data.contentJson)
            : ''
          : existing.contentMd;
    const updatePayload = {
      ...(validUpdatedById ? { updatedById: validUpdatedById } : {}),
      title: data.title ?? existing.title,
      contentJson:
        data.contentJson !== undefined
          ? data.contentJson !== null
            ? toInputJsonValue(data.contentJson)
            : Prisma.DbNull
          : data.contentMd !== undefined
            ? toInputJsonValue(buildTipTapDocFromText(data.contentMd))
            : undefined,
      contentMd: resolvedContentMd,
      tags:
        data.tags !== undefined
          ? normalizeTags(data.tags, { allowManualAcademicTerms: true })
          : existing.tags,
    };

    if (effectiveExpectedVersion !== undefined) {
      const affected = await client.libraryNote.updateMany({
        where: {
          id,
          ...scopeWhere,
          deletedAt: null,
          version: effectiveExpectedVersion,
        },
        data: {
          ...updatePayload,
          version: { increment: 1 },
        },
      });

      if (affected.count === 0) {
        const fresh = await client.libraryNote.findUnique({
          where: { id },
          select: { version: true },
        });
        throw new VersionMismatchException({
          aggregateType: 'Note',
          entityId: id,
          currentVersion: fresh?.version ?? existing.version,
          providedVersion: effectiveExpectedVersion,
        });
      }

      return {
        ...existing,
        ...updatePayload,
        contentJson:
          updatePayload.contentJson === Prisma.DbNull
            ? null
            : (updatePayload.contentJson ?? existing.contentJson),
        version: (existing.version ?? 1) + 1,
        updatedAt: new Date(),
      };
    }

    return client.libraryNote.update({
      where: { id },
      data: {
        ...updatePayload,
        version: { increment: 1 },
      },
    });
  }

  async softDelete(
    userId: string,
    id: string,
    expectedVersion?: number,
    tx?: Prisma.TransactionClient,
    projectId?: string,
  ): Promise<boolean> {
    const client = this.getClient(tx);
    const scopeWhere = this.buildScopeWhere(userId, projectId);
    const existing = await client.libraryNote.findFirst({
      where: { id, ...scopeWhere, deletedAt: null },
    });

    const result = await client.libraryNote.updateMany({
      where: {
        id,
        ...scopeWhere,
        deletedAt: null,
        ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
      },
      data: {
        deletedAt: new Date(),
        ...(isUuid(userId) ? { deletedById: userId } : {}),
        version: { increment: 1 },
      },
    });

    if (result.count === 0 && expectedVersion !== undefined && existing) {
      const fresh = await client.libraryNote.findUnique?.({
        where: { id },
        select: { version: true },
      });
      throw new VersionMismatchException({
        aggregateType: 'Note',
        entityId: id,
        currentVersion: fresh?.version ?? existing.version,
        providedVersion: expectedVersion,
      });
    }

    if (result.count > 0 && existing?.itemId) {
      await this.syncItemNoteCount(existing.itemId, tx);
    }

    return result.count > 0;
  }

  async reassignToItem(
    sourceItemIds: string[],
    targetItemId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (sourceItemIds.length === 0) return;
    const cleanSourceIds = sourceItemIds.filter((id) => id !== targetItemId);
    if (cleanSourceIds.length === 0) return;
    const client = this.getClient(tx);
    await client.libraryNote.updateMany({
      where: { itemId: { in: cleanSourceIds } },
      data: { itemId: targetItemId },
    });
    await Promise.all([
      ...cleanSourceIds.map((sourceId) => this.syncItemNoteCount(sourceId, tx)),
      this.syncItemNoteCount(targetItemId, tx),
    ]);
  }

  async createLiteratureNote(
    userId: string,
    itemId: string,
    content: string,
    source?: string,
    tx?: Prisma.TransactionClient,
    projectId?: string | null,
  ): Promise<void> {
    const trimmed = content.trim();
    if (!trimmed) return;
    const client = this.getClient(tx);

    const effectiveProjectId = normalizeProjectSpaceId(projectId) ?? null;
    let resolvedSpaceId = resolveSpaceId({
      userId,
      projectId: effectiveProjectId,
    });
    if (
      !effectiveProjectId &&
      typeof client.libraryItem?.findFirst === 'function'
    ) {
      const parentItem = await client.libraryItem.findFirst({
        where: { id: itemId, deletedAt: null },
        select: { spaceId: true },
      });
      if (parentItem?.spaceId) {
        resolvedSpaceId = parentItem.spaceId;
      }
    }

    const existing = await client.libraryNote.findFirst({
      where: {
        spaceId: resolvedSpaceId,
        itemId,
        contentMd: trimmed,
        deletedAt: null,
      },
    });
    if (existing) return;

    await client.libraryNote.create({
      data: {
        spaceId: resolvedSpaceId,
        itemId,
        title: source ? `Imported Note (${source})` : 'Imported Note',
        contentMd: trimmed,
        contentJson: toInputJsonValue(buildTipTapDocFromText(trimmed)),
        createdById: userId,
        tags: normalizeTags(['imported', ...(source ? [source] : [])]),
        version: 1,
      },
    });
    await this.syncItemNoteCount(itemId, tx);
  }

  async findItemAnnotations(
    itemId: string,
    opts?: {
      attachmentId?: string;
      annotationIds?: string[];
      userId?: string;
      projectId?: string;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<Annotation[]> {
    const client = this.getClient(tx);
    const cleanAnnotationIds = Array.isArray(opts?.annotationIds)
      ? opts.annotationIds.filter(
          (id) => typeof id === 'string' && id.trim().length > 0,
        )
      : [];
    const itemScopeWhere = opts?.userId
      ? this.buildScopeWhere(opts.userId, opts.projectId)
      : {};
    return client.annotation.findMany({
      where: {
        ...(opts?.attachmentId ? { attachmentId: opts.attachmentId } : {}),
        ...(cleanAnnotationIds.length > 0
          ? { id: { in: cleanAnnotationIds } }
          : {}),
        attachment: {
          itemId,
          deletedAt: null,
          ...(Object.keys(itemScopeWhere).length > 0
            ? {
                item: {
                  ...itemScopeWhere,
                  deletedAt: null,
                },
              }
            : {}),
        },
        deletedAt: null,
      },
      orderBy: [
        { pageIndex: 'asc' },
        { annotationSortIndex: 'asc' },
        { createdAt: 'asc' },
      ],
    });
  }
}

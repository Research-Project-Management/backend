import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, RelationType, TagType } from '@prisma/client';
import { PrismaService, isUuid } from '@/core';
import {
  normalizeProjectSpaceId,
  resolveSpaceId,
  disambiguateCitationKey,
  normalizeTags,
  resolveOrCreateAutomaticTagsInClient,
} from '@/modules/library/core';
import {
  CreateItemData,
  UpdateItemData,
  ItemDetail,
} from '@/modules/library/core/types/bibliographic.types';
import { TagInput } from '@/modules/library/catalog/types/catalog.types';
import {
  buildMyPublicationMetadata,
  calculateIdentifierChanges,
  normalizeItemIdentifiers,
} from '@/modules/library/catalog/specifications/identifier-change.domain';
import {
  ResolvedTag,
  buildTagTypeMap,
} from '@/modules/library/catalog/mappers/creator-tag.mapper';
import {
  buildCommandCreateInput,
  extractUniqueCreateCollectionIds,
  resolveCreateDefaultTagType,
} from '@/modules/library/catalog/mappers/item-command.mapper';
import {
  asRecord,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import { toInputJsonValue } from '../mappers/prisma-json.mapper';

type LooseTagTypeValue = TagType | (string & {}) | number;

export async function resolveOrCreateTags(
  client: Prisma.TransactionClient | PrismaService,
  userId: string,
  rawTagList: (TagInput | null | undefined)[],
  defaultTagType: TagType = TagType.manual,
  projectId?: string | null,
  existingItemTags?: ReadonlyArray<{
    tagId?: string;
    type?: LooseTagTypeValue;
    name?: string;
    tag?: { id?: string; name?: string; type?: LooseTagTypeValue };
  }>,
): Promise<ResolvedTag[]> {
  return resolveOrCreateAutomaticTagsInClient(
    client,
    userId,
    rawTagList,
    defaultTagType,
    projectId,
    {
      allowManualAcademicTerms: defaultTagType !== TagType.automatic,
      tagTypeMap: buildTagTypeMap(rawTagList),
      existingItemTags,
    },
  );
}

export async function syncTagsForCatalogItem(
  client: Prisma.TransactionClient | PrismaService,
  userId: string,
  itemId: string,
  rawTags: (TagInput | null | undefined)[],
  defaultTagType: TagType = TagType.manual,
  projectId?: string | null,
  existingItemTags?: ReadonlyArray<{
    tagId?: string;
    type?: LooseTagTypeValue;
    name?: string;
    tag?: { id?: string; name?: string; type?: LooseTagTypeValue };
  }>,
): Promise<void> {
  const normalizedTagsList = normalizeTags(rawTags, {
    allowManualAcademicTerms: defaultTagType !== TagType.automatic,
  });
  if (normalizedTagsList.length === 0) {
    await client.libraryItemTag.deleteMany({ where: { itemId } });
    return;
  }
  const resolvedTags = await resolveOrCreateTags(
    client,
    userId,
    rawTags,
    defaultTagType,
    projectId,
    existingItemTags,
  );
  if (resolvedTags.length === 0) {
    await client.libraryItemTag.deleteMany({ where: { itemId } });
    return;
  }
  const existingTypeByTagId = new Map<string, TagType>();
  if (Array.isArray(existingItemTags)) {
    for (const eit of existingItemTags) {
      const tid = eit?.tagId ?? eit?.tag?.id;
      const rawType = eit?.type ?? eit?.tag?.type;
      if (tid) {
        existingTypeByTagId.set(
          tid,
          rawType === 'automatic' ||
            rawType === 1 ||
            rawType === TagType.automatic
            ? TagType.automatic
            : TagType.manual,
        );
      }
    }
  }
  const resolvedIds = resolvedTags.map((t) => t.id);
  const changedTypeTagIds = resolvedTags
    .filter((t) => {
      const prevType = existingTypeByTagId.get(t.id);
      return prevType !== undefined && prevType !== t.type;
    })
    .map((t) => t.id);

  await client.libraryItemTag.deleteMany({
    where:
      changedTypeTagIds.length > 0
        ? {
            itemId,
            OR: [
              { tagId: { notIn: resolvedIds } },
              { tagId: { in: changedTypeTagIds } },
            ],
          }
        : { itemId, tagId: { notIn: resolvedIds } },
  });
  const orderedResolvedTags = [...resolvedTags].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  await client.libraryItemTag.createMany({
    data: orderedResolvedTags.map((t) => ({
      tagId: t.id,
      itemId,
      type: t.type,
    })),
    skipDuplicates: true,
  });
}

interface ItemIdentifierUpsertShape {
  where: { itemId_type: { itemId: string; type: string } };
  create: {
    itemId: string;
    type: string;
    value: string;
    canonicalUri: string | null;
  };
  update: {
    value: string;
    canonicalUri: string | null;
  };
}

export async function syncCreatedIdentifiers(
  client: {
    itemIdentifier?: {
      upsert?: (args: ItemIdentifierUpsertShape) => Promise<unknown>;
      createMany?: (...args: never[]) => Promise<unknown>;
    };
  },
  itemId: string,
  identifiers: ReadonlyArray<{
    type: string;
    value: string;
    canonicalUri?: string | null;
  }>,
): Promise<void> {
  const itemIdentifierDelegate = client.itemIdentifier;
  if (
    !itemIdentifierDelegate ||
    typeof itemIdentifierDelegate.upsert !== 'function' ||
    identifiers.length === 0
  ) {
    return;
  }
  const validIdentifiers = identifiers.filter((ident) => Boolean(ident.value));
  await Promise.all(
    validIdentifiers.map((ident) =>
      itemIdentifierDelegate.upsert!({
        where: { itemId_type: { itemId, type: ident.type } },
        create: {
          itemId,
          type: ident.type,
          value: ident.value,
          canonicalUri: ident.canonicalUri || null,
        },
        update: {
          value: ident.value,
          canonicalUri: ident.canonicalUri || null,
        },
      }),
    ),
  );
}

export async function syncUpdatedIdentifiers(
  client: {
    itemIdentifier?: {
      deleteMany?: (args: {
        where: { itemId: string; type: string };
      }) => Promise<unknown>;
      upsert?: (args: ItemIdentifierUpsertShape) => Promise<unknown>;
    };
  },
  itemId: string,
  cleanIds: Partial<
    Record<
      keyof ReturnType<typeof normalizeItemIdentifiers>,
      string | null | undefined
    >
  >,
  existing: ItemDetail | Record<string, unknown>,
  explicitIdentifiers?: ReadonlyArray<{
    type: string;
    value: string | null;
    canonicalUri?: string | null;
  }> | null,
): Promise<void> {
  const itemIdentifierDelegate = client.itemIdentifier;
  if (!itemIdentifierDelegate) return;
  const changes = calculateIdentifierChanges(
    cleanIds,
    existing,
    explicitIdentifiers,
  );
  await Promise.all(
    changes.map(async (change) => {
      if (!change.value) {
        if (typeof itemIdentifierDelegate.deleteMany === 'function') {
          await itemIdentifierDelegate.deleteMany({
            where: { itemId, type: change.type },
          });
        }
        return;
      }
      if (typeof itemIdentifierDelegate.upsert === 'function') {
        await itemIdentifierDelegate.upsert({
          where: { itemId_type: { itemId, type: change.type } },
          create: {
            itemId,
            type: change.type,
            value: change.value,
            canonicalUri: change.canonicalUri || null,
          },
          update: {
            value: change.value,
            canonicalUri: change.canonicalUri || null,
          },
        });
      }
    }),
  );
}

export async function sanitizeUpdateCollectionIds(params: {
  client: Prisma.TransactionClient | PrismaService;
  userId: string;
  validProjectId?: string;
  existingProjectId?: string | null;
  data: UpdateItemData;
}): Promise<UpdateItemData> {
  const { client, userId, validProjectId, existingProjectId, data } = params;
  const rawCollections = asRecord(data).collections;
  if (
    data.collectionIds === undefined &&
    rawCollections === undefined &&
    data.collectionId === undefined
  ) {
    return data;
  }

  const candidateColIds = Array.from(
    new Set(
      [
        ...(Array.isArray(data.collectionIds) ? data.collectionIds : []),
        ...(Array.isArray(rawCollections) ? rawCollections : []),
        ...(data.collectionId && typeof data.collectionId === 'string'
          ? [data.collectionId.trim()]
          : []),
      ].filter(
        (cid): cid is string =>
          typeof cid === 'string' && cid.trim().length > 0,
      ),
    ),
  );
  if (candidateColIds.length === 0 || !client.libraryCollection) {
    return data;
  }

  const targetProjectId = validProjectId ?? existingProjectId;
  const spaceId = resolveSpaceId({ userId, projectId: targetProjectId });
  const validCols = await client.libraryCollection.findMany({
    where: {
      id: { in: candidateColIds },
      spaceId,
      deletedAt: null,
    },
    select: { id: true },
  });
  if (!Array.isArray(validCols)) {
    return data;
  }

  const validColSet = new Set(validCols.map((c) => c.id));
  return {
    ...data,
    ...(data.collectionIds !== undefined || rawCollections !== undefined
      ? {
          collectionIds: candidateColIds.filter((cid) => validColSet.has(cid)),
        }
      : {}),
    ...(data.collectionId !== undefined
      ? {
          collectionId:
            data.collectionId && validColSet.has(data.collectionId.trim())
              ? data.collectionId.trim()
              : null,
        }
      : {}),
  };
}

export async function putItemRelationInClient(
  client: Prisma.TransactionClient | PrismaService,
  itemId: string,
  relation: {
    targetItemId?: string;
    relationType?: string;
    description?: string;
  },
): Promise<{ id: string } | undefined> {
  const targetItemId = relation.targetItemId;
  if (
    !targetItemId ||
    !isUuid(itemId) ||
    !isUuid(targetItemId) ||
    itemId === targetItemId
  ) {
    return undefined;
  }
  const [source, target] = await Promise.all([
    client.libraryItem.findUnique({
      where: { id: itemId },
      select: { spaceId: true, deletedAt: true },
    }),
    client.libraryItem.findUnique({
      where: { id: targetItemId },
      select: { spaceId: true, deletedAt: true },
    }),
  ]);
  if (!source || source.deletedAt || !target || target.deletedAt) {
    return undefined;
  }
  // Enforce strict scope boundary: target item must belong to the same project or personal library
  const srcRec = source as Record<string, unknown>;
  const tgtRec = target as Record<string, unknown>;
  const sameScope =
    typeof source.spaceId === 'string' && typeof target.spaceId === 'string'
      ? source.spaceId === target.spaceId
      : srcRec.projectId
        ? tgtRec.projectId === srcRec.projectId
        : !tgtRec.projectId && tgtRec.userId === srcRec.userId;
  if (!sameScope) return undefined;
  const rawType = (relation.relationType ?? '').trim().toLowerCase();
  const validRelationTypes = new Set<string>([
    'cites',
    'cited_by',
    'replicates',
    'extends',
    'is_preprint_of',
    'is_published_version_of',
    'is_translation_of',
    'supplements',
    'related',
    'rebuts',
    'uses_dataset',
    'survey_of',
  ]);
  if (rawType && !validRelationTypes.has(rawType)) {
    throw new BadRequestException(
      `Invalid relationType '${relation.relationType}'. Must be one of: ${Array.from(validRelationTypes).join(', ')}`,
    );
  }
  const relationType: RelationType = rawType
    ? (Object.values(RelationType).find((rt) => rt === rawType) ??
      RelationType.related)
    : RelationType.related;
  const description = relation.description || '';
  return client.itemRelation.upsert({
    where: {
      sourceItemId_targetItemId_relationType: {
        sourceItemId: itemId,
        targetItemId,
        relationType,
      },
    },
    create: { sourceItemId: itemId, targetItemId, relationType, description },
    update: { description },
  });
}

export async function removeItemRelationInClient(
  client: Prisma.TransactionClient | PrismaService,
  itemId: string,
  targetItemId: string,
  relationType?: RelationType,
): Promise<void> {
  if (!isUuid(itemId) || !isUuid(targetItemId) || itemId === targetItemId) {
    return;
  }
  const [source, target] = await Promise.all([
    client.libraryItem.findUnique({
      where: { id: itemId },
      select: { spaceId: true, deletedAt: true },
    }),
    client.libraryItem.findUnique({
      where: { id: targetItemId },
      select: { spaceId: true, deletedAt: true },
    }),
  ]);
  if (source && target) {
    const srcRec = source as Record<string, unknown>;
    const tgtRec = target as Record<string, unknown>;
    const sameScope =
      typeof source.spaceId === 'string' && typeof target.spaceId === 'string'
        ? source.spaceId === target.spaceId
        : srcRec.projectId
          ? tgtRec.projectId === srcRec.projectId
          : !tgtRec.projectId && tgtRec.userId === srcRec.userId;
    if (!sameScope) return;
  }
  await client.itemRelation.deleteMany({
    where: {
      ...(relationType ? { relationType } : {}),
      OR: [
        { sourceItemId: itemId, targetItemId },
        { sourceItemId: targetItemId, targetItemId: itemId },
      ],
    },
  });
}

const RELATION_PEER_SELECT = {
  id: true,
  title: true,
  itemType: true,
  year: true,
} as const;

export function buildCommandMutationInclude(
  userId: string,
  options?: { includeAttachmentRevisions?: boolean; orderNotes?: boolean },
) {
  return {
    collectionItems: {
      where: { collection: { deletedAt: null } },
      include: { collection: true },
    },
    itemTags: { include: { tag: true } },
    contributors: { orderBy: { orderIndex: 'asc' as const } },
    attachments: options?.includeAttachmentRevisions
      ? { where: { deletedAt: null }, include: { revisions: true } }
      : { where: { deletedAt: null } },
    notesList: options?.orderNotes
      ? { where: { deletedAt: null }, orderBy: { createdAt: 'desc' as const } }
      : { where: { deletedAt: null } },
    states: userId ? { where: { userId }, take: 1 } : false,
    identifiers: true,
    publications: { where: { userId } },
    outgoingRel: { include: { targetItem: { select: RELATION_PEER_SELECT } } },
    incomingRel: { include: { sourceItem: { select: RELATION_PEER_SELECT } } },
  } satisfies Prisma.LibraryItemInclude;
}

export async function setMyPublicationInClient(
  client: Prisma.TransactionClient | PrismaService,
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
    projectId?: string;
    stripSharedPublicationFlag?: boolean;
  },
) {
  if (!isUuid(id) || !isUuid(userId)) {
    throw new NotFoundException(`CatalogItem ${id} not found`);
  }
  const validProjectId = normalizeProjectSpaceId(options?.projectId);
  const scopeWhere = {
    spaceId: resolveSpaceId({ userId, projectId: validProjectId }),
  };
  const existing = await client.libraryItem.findFirst({
    where: { id, ...scopeWhere, deletedAt: null },
  });
  if (!existing) throw new NotFoundException(`CatalogItem ${id} not found`);
  if (isMyPublication) {
    const updatePayload = {
      ...(options?.contributorId !== undefined && {
        contributorId: options.contributorId,
      }),
      ...(options?.isPublic !== undefined && { isPublic: options.isPublic }),
      ...(options?.openAccessLicense !== undefined && {
        openAccessLicense: options.openAccessLicense,
      }),
    };
    await client.userPublication.upsert({
      where: { userId_itemId: { userId, itemId: id } },
      create: { userId, itemId: id, ...updatePayload },
      update: updatePayload,
    });
  } else {
    await client.userPublication.deleteMany({ where: { userId, itemId: id } });
  }
  const isSharedProjectItem = Boolean(
    validProjectId ||
    getStringField(asRecord(existing), 'projectId') ||
    (existing.spaceId && existing.spaceId !== userId) ||
    options?.stripSharedPublicationFlag,
  );
  if (isSharedProjectItem) {
    const existingMetaObj = isRecord(existing.metadata)
      ? existing.metadata
      : {};
    const hasStaleSharedPubKeys = [
      'isMyPublication',
      'myPublicationDetails',
      'publicationConfirmedAt',
      'openAccessLicense',
      'isPublicPublication',
      'publicationContributorId',
      'includeAttachmentsInMyPublications',
      'includeNotesInMyPublications',
      'authorshipConfirmed',
    ].some((k) => k in existingMetaObj);
    if (
      !hasStaleSharedPubKeys &&
      typeof client.libraryItem?.findUnique === 'function'
    ) {
      const reloaded = await client.libraryItem.findUnique({
        where: { id },
        include: buildCommandMutationInclude(userId),
      });
      if (reloaded) return reloaded;
    }
    const strippedMeta = buildMyPublicationMetadata(existing.metadata, false, {
      ...options,
      stripSharedFlag: true,
    });
    return client.libraryItem.update({
      where: { id },
      data: {
        metadata: toInputJsonValue(strippedMeta),
      },
      include: buildCommandMutationInclude(userId),
    });
  }
  const metadataObj = buildMyPublicationMetadata(
    existing.metadata,
    isMyPublication,
    options,
  );
  return client.libraryItem.update({
    where: { id },
    data: {
      metadata: toInputJsonValue(metadataObj),
      version: { increment: 1 },
    },
    include: buildCommandMutationInclude(userId),
  });
}

export async function resolveCreateItemRelations(
  client: Prisma.TransactionClient | PrismaService,
  userId: string,
  data: CreateItemData,
  projectId?: string,
) {
  const effectiveProjectId =
    (projectId && projectId !== 'user' && isUuid(projectId)
      ? projectId
      : undefined) ||
    (data.projectId && isUuid(data.projectId) ? data.projectId : null);
  const rawTagList = [
    ...(data.tags || []),
    ...(data.keywords || []),
    ...(data.labels || []),
  ];
  const defaultTagType = resolveCreateDefaultTagType(data);
  const rawUniqueCollectionIds = extractUniqueCreateCollectionIds(data);
  const spaceId = resolveSpaceId({ userId, projectId: effectiveProjectId });
  const [resolvedTags, validCollections] = await Promise.all([
    resolveOrCreateTags(
      client,
      userId,
      rawTagList,
      defaultTagType,
      effectiveProjectId,
    ),
    rawUniqueCollectionIds.length > 0 && client.libraryCollection
      ? client.libraryCollection.findMany({
          where: {
            id: { in: rawUniqueCollectionIds },
            spaceId,
            deletedAt: null,
          },
          select: { id: true },
        })
      : Promise.resolve(undefined),
  ]);
  const validCollectionIds = Array.isArray(validCollections)
    ? new Set(validCollections.map((c) => c.id))
    : undefined;
  const built = buildCommandCreateInput(
    userId,
    data,
    { resolvedTags, validCollectionIds },
    projectId,
  );
  if (built.rawCitationKey) {
    built.createData.citationKey = await disambiguateCitationKey(
      client,
      built.rawCitationKey,
      {
        userId,
        projectId: effectiveProjectId,
      },
    );
  }
  return built;
}

interface SpaceLabelFindManyDelegate {
  findMany(args: Record<string, unknown>): Promise<unknown>;
}

interface SpaceLabelUpsertDelegate {
  findFirst(args: Record<string, unknown>): Promise<unknown>;
  create(args: Record<string, unknown>): Promise<unknown>;
}

function hasSpaceLabelFindMany(
  client: unknown,
): client is { spaceLabel: SpaceLabelFindManyDelegate } {
  return (
    isRecord(client) &&
    isRecord(client.spaceLabel) &&
    typeof client.spaceLabel.findMany === 'function'
  );
}

function hasSpaceLabelUpsert(
  client: unknown,
): client is { spaceLabel: SpaceLabelUpsertDelegate } {
  return (
    isRecord(client) &&
    isRecord(client.spaceLabel) &&
    typeof client.spaceLabel.findFirst === 'function' &&
    typeof client.spaceLabel.create === 'function'
  );
}

export async function syncSpaceLabelsToLibraryTags(
  client: Prisma.TransactionClient | PrismaService,
  spaceId: string,
  userId: string,
): Promise<void> {
  const canCreateMany = typeof client.libraryTag?.createMany === 'function';
  const canUpsert = typeof client.libraryTag?.upsert === 'function';
  if (!hasSpaceLabelFindMany(client) || (!canCreateMany && !canUpsert)) {
    return;
  }
  try {
    const rawSpaceLabels = await client.spaceLabel.findMany({
      where: { spaceId, type: 'library' },
      select: { name: true, color: true, createdById: true },
    });
    if (!Array.isArray(rawSpaceLabels) || rawSpaceLabels.length === 0) return;

    const tagPayloads = rawSpaceLabels
      .filter(isRecord)
      .map((sl) => {
        const labelName = getStringField(sl, 'name') ?? '';
        return {
          spaceId,
          createdById: getStringField(sl, 'createdById') || userId,
          name: labelName,
          normalizedName: labelName.trim().toLowerCase(),
          color: getStringField(sl, 'color') || '#3b82f6',
          type: TagType.manual,
        };
      })
      .filter((t) => Boolean(t.name.trim()));
    if (tagPayloads.length === 0) return;

    if (canCreateMany) {
      await client.libraryTag.createMany({
        data: tagPayloads,
        skipDuplicates: true,
      });
    } else if (canUpsert) {
      await Promise.all(
        tagPayloads.map((tag) =>
          client.libraryTag.upsert({
            where: {
              spaceId_normalizedName: {
                spaceId,
                normalizedName: tag.normalizedName,
              },
            },
            update: {},
            create: tag,
          }),
        ),
      );
    }
  } catch {
    // Non-blocking sync
  }
}

export async function syncLibraryTagToSpaceLabel(
  client: Prisma.TransactionClient | PrismaService,
  spaceId: string,
  userId: string,
  name: string,
  color?: string | null,
): Promise<void> {
  if (!hasSpaceLabelUpsert(client)) return;
  try {
    const existing = await client.spaceLabel.findFirst({
      where: {
        spaceId,
        type: 'library',
        name: { equals: name.trim(), mode: 'insensitive' },
      },
    });
    if (!existing) {
      await client.spaceLabel.create({
        data: {
          spaceId,
          createdById: userId,
          name: name.trim(),
          color: color || '#3b82f6',
          type: 'library',
        },
      });
    }
  } catch {
    // Non-blocking sync
  }
}

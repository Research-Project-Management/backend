import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CollectionsRepository } from '@/modules/library/catalog/repositories/collections.repository';
import {
  CollectionDeleteStrategy,
  type AssignItemsToCollectionInput,
} from '@/modules/library/catalog/types/catalog.types';
import { normalizeParentId } from '@/modules/library/catalog/domain/state.domain';
import { TreeEngine } from '@/modules/library/catalog/domain/state.domain';
import {
  normalizeProjectSpaceId,
  resolveSpaceId,
  LIBRARY_EVENT_TYPES,
  TransactionHelpers,
  IUnitOfWork,
} from '@/modules/library/core';
import {
  asRecord,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

export async function validateCollectionReorderNoCycle(
  repo: CollectionsRepository,
  tree: TreeEngine,
  userId: string,
  collections: Array<{
    id: string;
    parentId?: string | null;
    orderIndex?: number;
  }>,
  projectId?: string,
  tx?: Prisma.TransactionClient,
): Promise<void> {
  if (!collections || collections.length === 0) return;
  const allCollections =
    (await (repo.findAllHierarchyNodes
      ? repo.findAllHierarchyNodes(userId, projectId, tx)
      : repo.findAll(userId, projectId, tx))) || [];
  if (allCollections.length === 0) return;
  const simulated: Array<{ id: string; parentId: string | null }> =
    allCollections.map((c) => ({ id: c.id, parentId: c.parentId }));
  const simulatedById = new Map(simulated.map((c) => [c.id, c]));
  for (const colUpdate of collections) {
    if (colUpdate.parentId !== undefined) {
      const normalizedParent = normalizeParentId(colUpdate.parentId);
      if (normalizedParent !== null) {
        if (normalizedParent === colUpdate.id) {
          throw new BadRequestException(
            'A collection cannot be its own parent',
          );
        }
        if (!simulatedById.has(normalizedParent)) {
          const parentRecord = await repo.findById(
            userId,
            normalizedParent,
            tx,
            projectId,
          );
          if (!parentRecord) {
            throw new BadRequestException(
              `Parent collection not found: ${normalizedParent}`,
            );
          }
          const parentNode = {
            id: parentRecord.id,
            parentId: parentRecord.parentId,
          };
          simulated.push(parentNode);
          simulatedById.set(parentNode.id, parentNode);
        }
      }
      const target = simulatedById.get(colUpdate.id);
      if (target) target.parentId = normalizedParent;
    }
  }

  // O(V + E) single-pass 3-color cycle detection across the entire simulated hierarchy
  const visitState = new Map<string, 1 | 2>();
  for (const node of simulated) {
    if (visitState.has(node.id)) continue;
    let cursor: string | null = node.id;
    const path: string[] = [];
    while (cursor !== null) {
      const state = visitState.get(cursor);
      if (state === 1) {
        throw new BadRequestException(
          'Reordering collections would create a circular hierarchy',
        );
      }
      if (state === 2) break;
      visitState.set(cursor, 1);
      path.push(cursor);
      cursor = simulatedById.get(cursor)?.parentId ?? null;
    }
    for (const visitedId of path) {
      visitState.set(visitedId, 2);
    }
  }
}

export async function executeAssignItemsToCollection(
  repo: CollectionsRepository,
  libraryTx: IUnitOfWork | undefined,
  userId: string,
  collectionId: string,
  dto: AssignItemsToCollectionInput,
  projectId?: string,
  onAfterCommit?: (ids: string[]) => Promise<void> | void,
): Promise<{ ids: string[]; count: number; ranPostCommitHook?: boolean }> {
  const ids = dto.itemIds || [];
  const validProjectId = normalizeProjectSpaceId(projectId);
  const scopeWhere: Prisma.LibraryItemWhereInput = {
    spaceId: resolveSpaceId({ userId, projectId: validProjectId }),
  };

  const validateInClient = async (tx?: Prisma.TransactionClient) => {
    const [collection, validItemIds] = await Promise.all([
      repo.findById(userId, collectionId, tx, projectId),
      ids.length > 0
        ? repo.findValidItemIds(ids, scopeWhere, tx)
        : Promise.resolve([]),
    ]);
    if (!collection) {
      throw new NotFoundException(`Collection not found: ${collectionId}`);
    }
    if (ids.length === 0) return false;
    const validIdSet = new Set(validItemIds);
    const invalidIds = ids.filter((id) => !validIdSet.has(id));
    if (invalidIds.length > 0) {
      throw new BadRequestException(
        `One or more items do not belong to library: ${invalidIds.join(', ')}`,
      );
    }
    return true;
  };

  if (libraryTx?.executeInTransaction) {
    let assigned = false;
    let ranPostCommitHook = false;
    await libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        const shouldProceed = await validateInClient(tx);
        if (!shouldProceed) return;
        assigned = true;
        await repo.addItemsToCollection(
          userId,
          collectionId,
          ids,
          tx,
          validProjectId,
        );
        const eventScope = { userId, projectId: validProjectId };
        if (helpers.appendChangesBatch) {
          await helpers.appendChangesBatch(
            eventScope,
            ids.map((itemId) => ({
              entityType: 'CollectionItem',
              entityId: `${collectionId}:${itemId}`,
              action: 'create',
              version: 1,
              data: { collectionId, itemId },
            })),
          );
        } else {
          for (const itemId of ids) {
            await helpers.appendChange(eventScope, {
              entityType: 'CollectionItem',
              entityId: `${collectionId}:${itemId}`,
              action: 'create',
              version: 1,
              data: { collectionId, itemId },
            });
          }
        }
        await helpers.publishOutbox(
          eventScope,
          collectionId,
          LIBRARY_EVENT_TYPES.COLLECTION_ITEMS_ASSIGNED,
          {
            collectionId,
            itemIds: ids,
            userId,
            projectId: validProjectId,
          },
        );
        if (onAfterCommit && helpers?.onAfterCommit) {
          ranPostCommitHook = true;
          helpers.onAfterCommit(() => onAfterCommit(ids));
        }
      },
    );
    if (!assigned) return { ids: [], count: 0, ranPostCommitHook };
    return { ids, count: ids.length, ranPostCommitHook };
  } else {
    const shouldProceed = await validateInClient();
    if (!shouldProceed) return { ids: [], count: 0 };
    await repo.addItemsToCollection(
      userId,
      collectionId,
      ids,
      undefined,
      validProjectId,
    );
  }
  return { ids, count: ids.length };
}

export async function transferCollectionItemMembershipsInTx(
  sourceItemIds: string[],
  targetItemId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (sourceItemIds.length === 0) return;
  const sourceItems = await tx.libraryCollectionItem.findMany({
    where: { itemId: { in: sourceItemIds } },
    select: { collectionId: true },
  });
  if (sourceItems.length > 0) {
    await tx.libraryCollectionItem.createMany({
      data: sourceItems.map((item) => ({
        itemId: targetItemId,
        collectionId: item.collectionId,
      })),
      skipDuplicates: true,
    });
  }
  await tx.libraryCollectionItem.deleteMany({
    where: { itemId: { in: sourceItemIds } },
  });
}

export async function executeDeleteCollectionWithCascade(
  repo: CollectionsRepository,
  tree: TreeEngine,
  libraryTx: IUnitOfWork | undefined,
  userId: string,
  collectionId: string,
  strategy: CollectionDeleteStrategy = 'orphan',
  projectId?: string,
  onAfterCommit?: (
    effectiveProjectId: string | undefined,
    affectedItemIds: string[],
  ) => Promise<void> | void,
): Promise<{
  effectiveProjectId?: string;
  affectedItemIds: string[];
  ranPostCommitHook?: boolean;
}> {
  const resolveCascadeTargets = async (tx?: Prisma.TransactionClient) => {
    const existing = await repo.findById(userId, collectionId, tx, projectId);
    if (!existing) {
      throw new NotFoundException(`Collection not found: ${collectionId}`);
    }
    const existingRec = existing as Record<string, unknown>;
    const effectiveProjectId =
      normalizeProjectSpaceId(
        projectId ??
          (typeof existingRec.projectId === 'string'
            ? existingRec.projectId
            : typeof existingRec.spaceId === 'string' &&
                existingRec.spaceId !== userId
              ? existingRec.spaceId
              : undefined),
      ) ?? undefined;
    const [initialAffectedItemIds, allCollections] = await Promise.all([
      repo.findItemIdsByCollection(
        userId,
        collectionId,
        tx,
        undefined,
        effectiveProjectId,
      ),
      strategy === 'cascade'
        ? repo.findAllHierarchyNodes
          ? repo.findAllHierarchyNodes(userId, effectiveProjectId, tx)
          : repo.findAll?.(userId, effectiveProjectId, tx)
        : Promise.resolve(undefined),
    ]);
    let affectedItemIds = initialAffectedItemIds;
    let descendantIds: string[] = [];
    if (strategy === 'cascade') {
      descendantIds = tree.getDescendantIds(allCollections || [], collectionId);
      if (descendantIds.length > 0) {
        const effectiveTx = tx && Object.keys(tx).length > 0 ? tx : undefined;
        const descendantItemLists = repo.findItemIdsByCollections
          ? [
              await repo.findItemIdsByCollections(
                userId,
                descendantIds,
                effectiveTx,
                undefined,
                effectiveProjectId,
              ),
            ]
          : await Promise.all(
              descendantIds.map((descId) =>
                repo.findItemIdsByCollection(
                  userId,
                  descId,
                  effectiveTx,
                  undefined,
                  effectiveProjectId,
                ),
              ),
            );
        affectedItemIds = Array.from(
          new Set([...affectedItemIds, ...descendantItemLists.flat()]),
        );
      }
    }
    const deletedCollectionIds =
      strategy === 'cascade' && descendantIds.length > 0
        ? Array.from(new Set([collectionId, ...descendantIds]))
        : [collectionId];
    let deletedItemIds = strategy === 'cascade' ? affectedItemIds : [];
    if (
      strategy === 'cascade' &&
      deletedItemIds.length > 0 &&
      repo.findExclusiveItemIdsByCollections
    ) {
      deletedItemIds = await repo.findExclusiveItemIdsByCollections(
        userId,
        deletedItemIds,
        deletedCollectionIds,
        tx,
        effectiveProjectId,
      );
    }
    return {
      existingParentId: existing.parentId ?? null,
      effectiveProjectId,
      affectedItemIds,
      deletedCollectionIds,
      deletedItemIds,
      preResolvedDelete:
        strategy === 'cascade'
          ? {
              targetCollectionIds: deletedCollectionIds,
              itemIds: deletedItemIds,
            }
          : undefined,
    };
  };

  if (libraryTx?.executeInTransaction) {
    return libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        const {
          existingParentId,
          effectiveProjectId,
          affectedItemIds,
          deletedCollectionIds,
          deletedItemIds,
          preResolvedDelete,
        } = await resolveCascadeTargets(tx);
        let reparentedChildCollections: Array<{ id: string; version: number }> =
          [];
        if (
          (strategy === 'orphan' || strategy === 'move-to-parent') &&
          tx?.libraryCollection?.findMany
        ) {
          const scopeWhere = {
            spaceId: resolveSpaceId({ userId, projectId: effectiveProjectId }),
          };
          reparentedChildCollections = await tx.libraryCollection.findMany({
            where: { ...scopeWhere, parentId: collectionId, deletedAt: null },
            select: { id: true, version: true },
          });
        }
        if (preResolvedDelete) {
          await repo.delete(
            userId,
            collectionId,
            strategy,
            tx,
            projectId,
            preResolvedDelete,
          );
        } else {
          await repo.delete(userId, collectionId, strategy, tx, projectId);
        }
        const eventScope = { userId, projectId: effectiveProjectId };
        if (
          deletedCollectionIds.length > 1 &&
          helpers.recordTombstonesBatch &&
          helpers.appendChangesBatch
        ) {
          const deletedColIso = new Date().toISOString();
          await helpers.recordTombstonesBatch(
            eventScope,
            deletedCollectionIds.map((cId) => ({
              entityType: 'Collection',
              entityId: cId,
            })),
          );
          await helpers.appendChangesBatch(
            eventScope,
            deletedCollectionIds.map((cId) => ({
              entityType: 'Collection',
              entityId: cId,
              action: 'delete',
              version: 0,
              data: { id: cId, deletedAt: deletedColIso },
            })),
          );
        } else {
          const deletedColIso = new Date().toISOString();
          for (const cId of deletedCollectionIds) {
            await helpers.recordTombstone(eventScope, {
              entityType: 'Collection',
              entityId: cId,
            });
            if (helpers.appendChange) {
              await helpers.appendChange(eventScope, {
                entityType: 'Collection',
                entityId: cId,
                action: 'delete',
                version: 0,
                data: { id: cId, deletedAt: deletedColIso },
              });
            }
          }
        }
        if (
          (strategy === 'orphan' || strategy === 'move-to-parent') &&
          reparentedChildCollections.length > 0
        ) {
          const nextParentId =
            strategy === 'move-to-parent' ? existingParentId : null;
          for (const child of reparentedChildCollections) {
            const nextVersion = (child.version || 1) + 1;
            await helpers.appendChange(eventScope, {
              entityType: 'Collection',
              entityId: child.id,
              action: 'update',
              version: nextVersion,
              data: { id: child.id, parentId: nextParentId },
            });
            await helpers.publishOutbox(
              eventScope,
              child.id,
              LIBRARY_EVENT_TYPES.COLLECTION_UPDATED,
              {
                id: child.id,
                parentId: nextParentId,
                version: nextVersion,
                projectId: effectiveProjectId,
              },
            );
          }
        }
        if (deletedItemIds.length > 0) {
          const deletedIso = new Date().toISOString();
          if (helpers.recordTombstonesBatch) {
            await helpers.recordTombstonesBatch(
              eventScope,
              deletedItemIds.map((itemId) => ({
                entityType: 'Item',
                entityId: itemId,
              })),
            );
          } else {
            for (const itemId of deletedItemIds) {
              await helpers.recordTombstone(eventScope, {
                entityType: 'Item',
                entityId: itemId,
              });
            }
          }
          if (helpers.appendChangesBatch) {
            await helpers.appendChangesBatch(
              eventScope,
              deletedItemIds.map((itemId) => ({
                entityType: 'Item',
                entityId: itemId,
                action: 'delete',
                version: 0,
                data: { id: itemId, deletedAt: deletedIso },
              })),
            );
          } else if (helpers.appendChange) {
            for (const itemId of deletedItemIds) {
              await helpers.appendChange(eventScope, {
                entityType: 'Item',
                entityId: itemId,
                action: 'delete',
                version: 0,
                data: { id: itemId, deletedAt: deletedIso },
              });
            }
          }
          if (helpers.publishOutboxBatch) {
            await helpers.publishOutboxBatch(
              eventScope,
              deletedItemIds.map((itemId) => ({
                aggregateId: itemId,
                eventType: LIBRARY_EVENT_TYPES.ITEM_DELETED,
                payload: {
                  id: itemId,
                  itemId: itemId,
                  deletedAt: deletedIso,
                  projectId: effectiveProjectId,
                },
              })),
            );
          } else {
            for (const itemId of deletedItemIds) {
              await helpers.publishOutbox(
                eventScope,
                itemId,
                LIBRARY_EVENT_TYPES.ITEM_DELETED,
                {
                  id: itemId,
                  itemId: itemId,
                  deletedAt: deletedIso,
                  projectId: effectiveProjectId,
                },
              );
            }
          }
        }
        await helpers.publishOutbox(
          eventScope,
          collectionId,
          LIBRARY_EVENT_TYPES.COLLECTION_DELETED,
          {
            id: collectionId,
            strategy,
            deletedAt: new Date(),
            projectId: effectiveProjectId,
            deletedCollectionIds,
            deletedItemIds,
          },
        );
        let ranPostCommitHook = false;
        if (onAfterCommit && helpers?.onAfterCommit) {
          ranPostCommitHook = true;
          helpers.onAfterCommit(() =>
            onAfterCommit(effectiveProjectId, affectedItemIds),
          );
        }
        return { effectiveProjectId, affectedItemIds, ranPostCommitHook };
      },
    );
  }

  const { effectiveProjectId, affectedItemIds } = await resolveCascadeTargets();
  await repo.delete(userId, collectionId, strategy, undefined, projectId);
  return { effectiveProjectId, affectedItemIds };
}

export async function executeCopyCollectionSubtree(
  repo: CollectionsRepository,
  tree: TreeEngine,
  libraryTx: IUnitOfWork | undefined,
  userId: string,
  collectionId: string,
  targetParentId?: string | null,
  projectId?: string,
  onAfterCommit?: (
    effectiveProjectId: string | undefined,
    affectedItemIds: string[],
  ) => Promise<void> | void,
): Promise<{
  collection: Awaited<ReturnType<CollectionsRepository['create']>>;
  copiedCount: number;
  effectiveProjectId?: string;
  affectedItemIds: string[];
  ranPostCommitHook?: boolean;
}> {
  const normalizedTargetParentId = normalizeParentId(targetParentId);

  const runCopy = async (
    tx?: Prisma.TransactionClient,
    helpers?: TransactionHelpers,
  ) => {
    const root = await repo.findById(userId, collectionId, tx, projectId);
    if (!root) {
      throw new NotFoundException(`Collection not found: ${collectionId}`);
    }

    const rootRec = root as Record<string, unknown>;
    const effectiveProjectId =
      normalizeProjectSpaceId(
        projectId ??
          (typeof rootRec.projectId === 'string'
            ? rootRec.projectId
            : typeof rootRec.spaceId === 'string' && rootRec.spaceId !== userId
              ? rootRec.spaceId
              : undefined),
      ) ?? undefined;
    const allCollections =
      (await repo.findAll(userId, effectiveProjectId, tx)) || [];

    if (normalizedTargetParentId) {
      if (normalizedTargetParentId === collectionId) {
        throw new BadRequestException(
          'Cannot copy collection into itself or its descendants',
        );
      }
      const parentExists =
        allCollections.some((c) => c.id === normalizedTargetParentId) ||
        Boolean(
          await repo.findById(
            userId,
            normalizedTargetParentId,
            tx,
            effectiveProjectId,
          ),
        );
      if (!parentExists) {
        throw new BadRequestException(
          `Target parent collection not found: ${normalizedTargetParentId}`,
        );
      }
      const descendantIds = tree.getDescendantIds(allCollections, collectionId);
      if (descendantIds.includes(normalizedTargetParentId)) {
        throw new BadRequestException(
          'Cannot copy collection into itself or its descendants',
        );
      }
    }

    const childrenByParent = new Map<string, typeof allCollections>();
    for (const col of allCollections) {
      if (col.parentId) {
        const list = childrenByParent.get(col.parentId) ?? [];
        list.push(col);
        childrenByParent.set(col.parentId, list);
      }
    }

    const affectedItemIdSet = new Set<string>();
    let copiedCount = 0;
    const eventScope = { userId, projectId: effectiveProjectId };

    const cloneNode = async (
      source: NonNullable<typeof root> | (typeof allCollections)[number],
      destParentId: string | null,
      isRoot: boolean,
    ): Promise<Awaited<ReturnType<CollectionsRepository['create']>>> => {
      const copyName = isRoot ? `${source.name} (Copy)` : source.name;
      const created = await repo.create(
        userId,
        {
          name: copyName,
          description: source.description ?? undefined,
          color: source.color ?? undefined,
          icon: source.icon ?? undefined,
          parentId: destParentId,
          sortOrder: isRoot ? undefined : source.sortOrder,
          projectId: effectiveProjectId ?? null,
          createdById: userId,
        },
        tx,
      );
      copiedCount += 1;

      if (helpers) {
        await helpers.appendChange(eventScope, {
          entityType: 'Collection',
          entityId: created.id,
          action: 'create',
          version: created.version ?? 1,
          data: created,
        });
        await helpers.publishOutbox(
          eventScope,
          created.id,
          LIBRARY_EVENT_TYPES.COLLECTION_CREATED,
          created,
        );
      }

      const sourceRec = asRecord(source);
      const inlineItems = Array.isArray(sourceRec.collectionItems)
        ? sourceRec.collectionItems
        : undefined;
      const itemIds = inlineItems
        ? inlineItems
            .filter(isRecord)
            .map((ci) => getStringField(ci, 'itemId'))
            .filter((id): id is string => Boolean(id))
        : await repo.findItemIdsByCollection(
            userId,
            source.id,
            tx,
            undefined,
            effectiveProjectId,
          );
      if (itemIds && itemIds.length > 0) {
        await repo.addItemsToCollection(
          userId,
          created.id,
          itemIds,
          tx,
          effectiveProjectId,
        );
        for (const id of itemIds) {
          affectedItemIdSet.add(id);
        }
        if (helpers) {
          if (helpers.appendChangesBatch) {
            await helpers.appendChangesBatch(
              eventScope,
              itemIds.map((itemId) => ({
                entityType: 'CollectionItem',
                entityId: `${created.id}:${itemId}`,
                action: 'create',
                version: 1,
                data: { collectionId: created.id, itemId },
              })),
            );
          } else {
            for (const itemId of itemIds) {
              await helpers.appendChange(eventScope, {
                entityType: 'CollectionItem',
                entityId: `${created.id}:${itemId}`,
                action: 'create',
                version: 1,
                data: { collectionId: created.id, itemId },
              });
            }
          }
          await helpers.publishOutbox(
            eventScope,
            created.id,
            LIBRARY_EVENT_TYPES.COLLECTION_ITEMS_ASSIGNED,
            {
              collectionId: created.id,
              itemIds,
              userId,
              projectId: effectiveProjectId,
            },
          );
        }
      }

      const children = childrenByParent.get(source.id) ?? [];
      for (const child of children) {
        await cloneNode(child, created.id, false);
      }

      return created;
    };

    const rootClone = await cloneNode(root, normalizedTargetParentId, true);
    const affectedItemIds = Array.from(affectedItemIdSet);
    let ranPostCommitHook = false;
    if (onAfterCommit && helpers?.onAfterCommit) {
      ranPostCommitHook = true;
      helpers.onAfterCommit(() =>
        onAfterCommit(effectiveProjectId, affectedItemIds),
      );
    }
    return {
      collection: rootClone,
      copiedCount,
      effectiveProjectId,
      affectedItemIds,
      ranPostCommitHook,
    };
  };

  if (libraryTx?.executeInTransaction) {
    return libraryTx.executeInTransaction(
      (tx: Prisma.TransactionClient, helpers: TransactionHelpers) =>
        runCopy(tx, helpers),
    );
  }
  return runCopy();
}

import { LibraryChange, Prisma } from '@prisma/client';
import { toJsonValue } from '@/modules/library/core';

export async function tryCoalesceSyntheticDeleteChange(params: {
  client: { libraryChange?: Prisma.TransactionClient['libraryChange'] };
  spaceId: string;
  actorId: string | null;
  entityType: string;
  entityId: string;
  version: number;
  data: unknown;
}): Promise<LibraryChange | null> {
  const { client, spaceId, actorId, entityType, entityId, version, data } =
    params;
  if (
    typeof client.libraryChange?.findFirst !== 'function' ||
    typeof client.libraryChange?.update !== 'function'
  ) {
    return null;
  }

  const latest = await client.libraryChange.findFirst({
    where: { spaceId, entityType, entityId },
    orderBy: { seq: 'desc' },
    select: { id: true, action: true, version: true, data: true },
  });

  if (
    latest &&
    latest.action === 'delete' &&
    latest.version === 0 &&
    (latest.data === null || latest.data === undefined)
  ) {
    return client.libraryChange.update({
      where: { id: latest.id },
      data: {
        actorId,
        version,
        data: toJsonValue(data) ?? Prisma.JsonNull,
      },
    });
  }
  return null;
}

export async function findOpenSyntheticDeleteIdsMap(params: {
  client: { libraryChange?: Prisma.TransactionClient['libraryChange'] };
  spaceId: string;
  deleteEntries: Array<{ entityType: string; entityId: string }>;
}): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const { client, spaceId, deleteEntries } = params;
  if (
    deleteEntries.length === 0 ||
    typeof client.libraryChange?.findMany !== 'function' ||
    typeof client.libraryChange?.update !== 'function'
  ) {
    return result;
  }

  const uniquePairs = Array.from(
    new Map(
      deleteEntries.map((e) => [
        `${e.entityType}:${e.entityId}`,
        { entityType: e.entityType, entityId: e.entityId },
      ]),
    ).values(),
  );

  const latestChanges = await client.libraryChange.findMany({
    where: { spaceId, OR: uniquePairs },
    distinct: ['entityType', 'entityId'],
    orderBy: { seq: 'desc' },
    select: {
      id: true,
      entityType: true,
      entityId: true,
      action: true,
      version: true,
      data: true,
    },
  });

  for (const ch of latestChanges) {
    const key = `${ch.entityType}:${ch.entityId}`;
    if (
      !result.has(key) &&
      ch.action === 'delete' &&
      ch.version === 0 &&
      (ch.data === null || ch.data === undefined)
    ) {
      result.set(key, ch.id);
    }
  }
  return result;
}

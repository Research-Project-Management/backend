import type { Prisma } from '@prisma/client';
import type {
  KeysetSortField,
  SortDirection,
} from '../core/types/experiments.type';

export function buildKeysetCursorWhere(
  sortField: KeysetSortField,
  sortDir: SortDirection,
  sortValue: string | number,
  id: string,
): Prisma.ExperimentRunWhereInput {
  const idFilter = sortDir === 'asc' ? { gt: id } : { lt: id };
  if (sortField === 'createdAt') {
    const dt = new Date(String(sortValue));
    return {
      OR: [
        { createdAt: sortDir === 'asc' ? { gt: dt } : { lt: dt } },
        { createdAt: dt, id: idFilter },
      ],
    };
  }
  if (sortField === 'updatedAt') {
    const dt = new Date(String(sortValue));
    return {
      OR: [
        { updatedAt: sortDir === 'asc' ? { gt: dt } : { lt: dt } },
        { updatedAt: dt, id: idFilter },
      ],
    };
  }
  if (sortField === 'name') {
    const name = String(sortValue);
    return {
      OR: [
        { name: sortDir === 'asc' ? { gt: name } : { lt: name } },
        { name, id: idFilter },
      ],
    };
  }
  const ms = Number(sortValue);
  return {
    OR: [
      { durationMs: sortDir === 'asc' ? { gt: ms } : { lt: ms } },
      { durationMs: ms, id: idFilter },
      ...(sortDir === 'asc' ? [{ durationMs: null }] : []),
    ],
  };
}

export function buildStandardRunOrderBy(
  sortField: KeysetSortField,
  sortDir: SortDirection,
): Prisma.ExperimentRunOrderByWithRelationInput[] {
  if (sortField === 'updatedAt')
    return [{ updatedAt: sortDir }, { id: sortDir }];
  if (sortField === 'durationMs')
    return [{ durationMs: sortDir }, { id: sortDir }];
  if (sortField === 'name') return [{ name: sortDir }, { id: sortDir }];
  return [{ createdAt: sortDir }, { id: sortDir }];
}

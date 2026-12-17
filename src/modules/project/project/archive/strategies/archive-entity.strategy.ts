import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, isUuid } from '@/core';
import { USER_SELECT } from '../../core/core.repository';
import {
  ArchiveEntityType,
  ArchivePageSlice,
  ArchivedWorkItemSummary,
} from '../types/archive.types';
import { mapArchivedWorkItemSummary } from '../domain/archive.domain';

export const DEFAULT_ARCHIVE_PAGE_LIMIT = 50;
export const MAX_ARCHIVE_PAGE_LIMIT = 100;
export const MAX_ARCHIVE_BULK_BATCH = 200;

export interface ArchiveListParams {
  search?: string;
  cursor?: string;
  limit: number;
}

export function clampArchiveLimit(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw))
    return DEFAULT_ARCHIVE_PAGE_LIMIT;
  return Math.min(MAX_ARCHIVE_PAGE_LIMIT, Math.max(1, Math.trunc(raw)));
}

export function sanitizeArchiveBatchIds(ids?: readonly string[]): string[] {
  if (!ids || ids.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (out.length >= MAX_ARCHIVE_BULK_BATCH) break;
    if (isUuid(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export interface ArchiveEntityStrategy<TItem> {
  readonly entityType: ArchiveEntityType;
  list(
    projectId: string,
    params: ArchiveListParams,
  ): Promise<ArchivePageSlice<TItem>>;
  count(projectId: string, search?: string): Promise<number>;
  archive(projectId: string, ids: readonly string[]): Promise<number>;
  restore(projectId: string, ids: readonly string[]): Promise<number>;
  moveToTrash(projectId: string, ids: readonly string[]): Promise<number>;
}

@Injectable()
export class WorkItemArchiveStrategy implements ArchiveEntityStrategy<ArchivedWorkItemSummary> {
  readonly entityType = 'work-items' as const;
  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(
    projectId: string,
    search?: string,
  ): Prisma.WorkItemWhereInput {
    const where: Prisma.WorkItemWhereInput = {
      spaceId: projectId,
      archivedAt: { not: null },
      deletedAt: null,
    };
    const query = search?.trim();
    if (query)
      where.OR = [
        { title: { contains: query, mode: 'insensitive' } },
        { identifier: { contains: query, mode: 'insensitive' } },
      ];
    return where;
  }

  async list(
    projectId: string,
    params: ArchiveListParams,
  ): Promise<ArchivePageSlice<ArchivedWorkItemSummary>> {
    const limit = clampArchiveLimit(params.limit);
    const cursor =
      params.cursor && isUuid(params.cursor) ? params.cursor : undefined;
    const rows = await this.prisma.workItem.findMany({
      where: this.buildWhere(projectId, params.search),
      select: {
        id: true,
        identifier: true,
        title: true,
        priority: true,
        stateId: true,
        completed: true,
        archivedAt: true,
        updatedAt: true,
        spaceId: true,
        state: { select: { group: true } },
        assignee: { select: USER_SELECT },
      },
      orderBy: [{ archivedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > limit;
    const selected = hasMore ? rows.slice(0, limit) : rows;
    const items = selected.map(mapArchivedWorkItemSummary);
    return {
      items,
      nextCursor:
        hasMore && items.length > 0 ? items[items.length - 1].id : null,
      hasMore,
    };
  }

  count(projectId: string, search?: string) {
    return this.prisma.workItem.count({
      where: this.buildWhere(projectId, search),
    });
  }

  async archive(projectId: string, ids: readonly string[]) {
    const validIds = sanitizeArchiveBatchIds(ids);
    if (validIds.length === 0) return 0;
    const result = await this.prisma.workItem.updateMany({
      where: {
        id: { in: validIds },
        spaceId: projectId,
        archivedAt: null,
        deletedAt: null,
      },
      data: { archivedAt: new Date() },
    });
    return result.count;
  }

  async restore(projectId: string, ids: readonly string[]) {
    const validIds = sanitizeArchiveBatchIds(ids);
    if (validIds.length === 0) return 0;
    const result = await this.prisma.workItem.updateMany({
      where: { id: { in: validIds }, spaceId: projectId, deletedAt: null },
      data: { archivedAt: null },
    });
    return result.count;
  }

  async moveToTrash(projectId: string, ids: readonly string[]) {
    const validIds = sanitizeArchiveBatchIds(ids);
    if (validIds.length === 0) return 0;
    const result = await this.prisma.workItem.updateMany({
      where: {
        id: { in: validIds },
        spaceId: projectId,
        archivedAt: { not: null },
        deletedAt: null,
      },
      data: { deletedAt: new Date() },
    });
    return result.count;
  }
}

@Injectable()
export class ArchiveStrategyRegistry {
  constructor(public readonly workItems: WorkItemArchiveStrategy) {}
  get(type: ArchiveEntityType): ArchiveEntityStrategy<ArchivedWorkItemSummary> {
    if (type !== 'work-items')
      throw new Error(`Unsupported archive entity type: ${type}`);
    return this.workItems;
  }
}

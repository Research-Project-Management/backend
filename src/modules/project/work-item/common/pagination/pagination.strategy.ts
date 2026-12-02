/**
 * GoF Strategy + Factory Method for Backend Work-Item Pagination.
 *
 * Complexity guarantees:
 * - CursorPaginationStrategy: O(log N + K) DB B-Tree index seek via `cursor: { id }`,
 *   O(1) `hasMore` detection using `take: limit + 1` (no extra `COUNT(*)` query).
 * - OffsetPaginationStrategy: O(offset + K) fallback for legacy `page` / `limit` callers.
 */

export interface PaginationInput {
  cursor?: string;
  page?: number;
  limit?: number;
  defaultLimit?: number;
  maxLimit?: number;
}

export interface PrismaPaginationArgs {
  take: number;
  skip?: number;
  cursor?: { id: string };
}

export interface PaginatedSlice<T extends { id: string }> {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface PaginationStrategy {
  buildPrismaArgs(input: PaginationInput): PrismaPaginationArgs;
  slice<T extends { id: string }>(
    rows: T[],
    effectiveLimit: number,
  ): PaginatedSlice<T>;
}

function clampLimit(
  limit?: number,
  defaultLimit = 50,
  maxLimit = 200,
): number {
  const raw = typeof limit === 'number' && Number.isFinite(limit) ? limit : defaultLimit;
  return Math.max(1, Math.min(Math.floor(raw), maxLimit));
}

export class CursorPaginationStrategy implements PaginationStrategy {
  buildPrismaArgs(input: PaginationInput): PrismaPaginationArgs {
    const limit = clampLimit(input.limit, input.defaultLimit, input.maxLimit);
    return {
      take: limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    };
  }

  slice<T extends { id: string }>(
    rows: T[],
    effectiveLimit: number,
  ): PaginatedSlice<T> {
    const hasMore = rows.length > effectiveLimit;
    const items = hasMore ? rows.slice(0, effectiveLimit) : rows;
    const nextCursor =
      hasMore && items.length > 0 ? items[items.length - 1].id : null;
    return { items, hasMore, nextCursor };
  }
}

export class OffsetPaginationStrategy implements PaginationStrategy {
  buildPrismaArgs(input: PaginationInput): PrismaPaginationArgs {
    const limit = clampLimit(input.limit, input.defaultLimit, input.maxLimit);
    const page =
      typeof input.page === 'number' && Number.isFinite(input.page) && input.page > 0
        ? Math.floor(input.page)
        : 1;
    return {
      take: limit,
      skip: (page - 1) * limit,
    };
  }

  slice<T extends { id: string }>(
    rows: T[],
    effectiveLimit: number,
  ): PaginatedSlice<T> {
    const hasMore = rows.length >= effectiveLimit;
    const nextCursor =
      hasMore && rows.length > 0 ? rows[rows.length - 1].id : null;
    return { items: rows, hasMore, nextCursor };
  }
}

export class PaginationStrategyFactory {
  private static readonly cursorStrategy = new CursorPaginationStrategy();
  private static readonly offsetStrategy = new OffsetPaginationStrategy();

  static resolve(input: PaginationInput): {
    strategy: PaginationStrategy;
    args: PrismaPaginationArgs;
    limit: number;
  } {
    const limit = clampLimit(input.limit, input.defaultLimit, input.maxLimit);
    const strategy =
      input.cursor !== undefined
        ? this.cursorStrategy
        : this.offsetStrategy;
    return {
      strategy,
      args: strategy.buildPrismaArgs(input),
      limit,
    };
  }
}

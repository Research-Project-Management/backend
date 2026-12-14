import {
  ArchiveStrategyRegistry,
  MAX_ARCHIVE_BULK_BATCH,
  PageArchiveStrategy,
  WorkItemArchiveStrategy,
  clampArchiveLimit,
  sanitizeArchiveBatchIds,
} from '@/modules/project/project/archive/strategies/archive-entity.strategy';
import { ArchiveService } from '@/modules/project/project/archive/archive.service';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const PROJECT_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('Archive Strategy Core (GoF + Big-O + Scale)', () => {
  it('clamps page limit strictly within [1, 100] with default 50', () => {
    expect(clampArchiveLimit(undefined)).toBe(50);
    expect(clampArchiveLimit(0)).toBe(1);
    expect(clampArchiveLimit(-10)).toBe(1);
    expect(clampArchiveLimit(9999)).toBe(100);
    expect(clampArchiveLimit(25)).toBe(25);
  });

  it('deduplicates, validates UUIDs, and caps bulk batches at 200', () => {
    expect(
      sanitizeArchiveBatchIds([UUID_1, 'not-a-uuid', UUID_1, UUID_2]),
    ).toEqual([UUID_1, UUID_2]);

    const huge = Array.from({ length: 350 }, (_, i) => {
      const hex = i.toString(16).padStart(12, '0');
      return `11111111-1111-4111-8111-${hex}`;
    });
    expect(sanitizeArchiveBatchIds(huge)).toHaveLength(MAX_ARCHIVE_BULK_BATCH);
  });

  it('WorkItemArchiveStrategy.list returns keyset nextCursor and hasMore with take = limit + 1', async () => {
    const now = new Date();
    const prisma = {
      workItem: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: UUID_1,
            identifier: 'FLX-1',
            title: 'One',
            priority: 'high',
            stateId: null,
            completed: true,
            archivedAt: now,
            updatedAt: now,
            projectId: PROJECT_UUID,
            state: { group: 'completed' },
            assignee: null,
          },
          {
            id: UUID_2,
            identifier: 'FLX-2',
            title: 'Two',
            priority: 'low',
            stateId: null,
            completed: true,
            archivedAt: now,
            updatedAt: now,
            projectId: PROJECT_UUID,
            state: { group: 'completed' },
            assignee: null,
          },
          {
            id: UUID_3,
            identifier: 'FLX-3',
            title: 'Three',
            priority: 'none',
            stateId: null,
            completed: true,
            archivedAt: now,
            updatedAt: now,
            projectId: PROJECT_UUID,
            state: { group: 'completed' },
            assignee: null,
          },
        ]),
      },
    };

    const strategy = new WorkItemArchiveStrategy(prisma as never);
    const slice = await strategy.list(PROJECT_UUID, { limit: 2 });

    expect(prisma.workItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 3,
        orderBy: [{ archivedAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(slice.items).toHaveLength(2);
    expect(slice.hasMore).toBe(true);
    expect(slice.nextCursor).toBe(UUID_2);
  });

  it('ArchiveService uses Redis count cache on hit and invalidates on delete', async () => {
    const workItemsStrategy = {
      entityType: 'work-items' as const,
      list: jest
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
      count: jest.fn().mockResolvedValue(2500),
      archive: jest.fn().mockResolvedValue(1),
      restore: jest.fn().mockResolvedValue(1),
      deletePermanently: jest.fn().mockResolvedValue(2),
    };
    const pagesStrategy = {
      entityType: 'pages' as const,
      list: jest
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
      count: jest.fn().mockResolvedValue(400),
      archive: jest.fn().mockResolvedValue(0),
      restore: jest.fn().mockResolvedValue(0),
      deletePermanently: jest.fn().mockResolvedValue(1),
    };
    const registry = new ArchiveStrategyRegistry(
      workItemsStrategy as unknown as WorkItemArchiveStrategy,
      pagesStrategy as unknown as PageArchiveStrategy,
    );

    const archiveRepo = {
      resolveCanonicalProjectId: jest.fn().mockResolvedValue(PROJECT_UUID),
    };
    const cache = {
      get: jest
        .fn()
        .mockResolvedValue({ workItems: 2500, pages: 400, total: 2900 }),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    const service = new ArchiveService(
      archiveRepo as never,
      {} as never,
      undefined,
      cache as never,
      registry,
    );

    const res = await service.getProjectArchives(PROJECT_UUID, {
      type: 'work-items',
      limit: 50,
    });
    expect(res.counts).toEqual({ workItems: 2500, pages: 400, total: 2900 });
    expect(workItemsStrategy.count).not.toHaveBeenCalled();
    expect(pagesStrategy.count).not.toHaveBeenCalled();

    const delRes = await service.deleteProjectArchives(
      PROJECT_UUID,
      { workItemIds: [UUID_1, UUID_2], pageIds: [UUID_3] },
      UUID_1,
    );
    expect(delRes.deletedWorkItems).toBe(2);
    expect(delRes.deletedPages).toBe(1);
    expect(cache.del).toHaveBeenCalledWith(
      `project:archives:counts:${PROJECT_UUID}`,
    );
  });

  it('ArchiveService coalesces concurrent cold-cache count requests via single-flight', async () => {
    const workItemsStrategy = {
      entityType: 'work-items' as const,
      list: jest
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
      count: jest
        .fn()
        .mockImplementation(
          () => new Promise((resolve) => setTimeout(() => resolve(1800), 15)),
        ),
      archive: jest.fn().mockResolvedValue(0),
      restore: jest.fn().mockResolvedValue(0),
      deletePermanently: jest.fn().mockResolvedValue(0),
    };
    const pagesStrategy = {
      entityType: 'pages' as const,
      list: jest
        .fn()
        .mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
      count: jest
        .fn()
        .mockImplementation(
          () => new Promise((resolve) => setTimeout(() => resolve(300), 15)),
        ),
      archive: jest.fn().mockResolvedValue(0),
      restore: jest.fn().mockResolvedValue(0),
      deletePermanently: jest.fn().mockResolvedValue(0),
    };
    const registry = new ArchiveStrategyRegistry(
      workItemsStrategy as unknown as WorkItemArchiveStrategy,
      pagesStrategy as unknown as PageArchiveStrategy,
    );
    const archiveRepo = {
      resolveCanonicalProjectId: jest.fn().mockResolvedValue(PROJECT_UUID),
    };
    const cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };

    const service = new ArchiveService(
      archiveRepo as never,
      {} as never,
      undefined,
      cache as never,
      registry,
    );

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        service.getProjectArchives(PROJECT_UUID, {
          type: 'work-items',
          limit: 50,
        }),
      ),
    );

    expect(workItemsStrategy.count).toHaveBeenCalledTimes(1);
    expect(pagesStrategy.count).toHaveBeenCalledTimes(1);
    for (const r of results) {
      expect(r.counts).toEqual({ workItems: 1800, pages: 300, total: 2100 });
    }
  });
});

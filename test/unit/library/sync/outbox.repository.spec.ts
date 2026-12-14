import { OutboxRepository } from '@/modules/library/sync/repositories/outbox.repository';

describe('OutboxRepository', () => {
  it('claims events from the Prisma table and supports legacy tenant columns', async () => {
    const queryRaw = jest.fn(
      async (_query: TemplateStringsArray, ..._values: unknown[]) => [],
    );
    const repository = new OutboxRepository({ $queryRaw: queryRaw } as never);

    await expect(repository.claimBatch()).resolves.toEqual([]);

    const sql = queryRaw.mock.calls[0][0].join('');
    expect(sql.match(/"public"\."outbox_events"/g)).toHaveLength(3);
    expect(sql).toContain("to_jsonb(outbox_events) ->> 'project_id'");
    expect(sql).toContain("to_jsonb(outbox_events) ->> 'user_id'");
    expect(sql).toContain('e.space_id AS "spaceId"');
    expect(sql).toContain('e.actor_id AS "actorId"');
    expect(sql).not.toContain('to_jsonb(e)');

    queryRaw.mockResolvedValueOnce([
      {
        id: 'evt-legacy',
        spaceId: '',
        actorId: null,
        userId: 'user-1',
        projectId: 'proj-1',
        aggregateId: 'agg-1',
        eventType: 'library.item.created',
        payload: {},
        status: 'PROCESSING',
        retryCount: 0,
        error: null,
        scheduledAt: null,
        claimedAt: new Date().toISOString(),
        leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
        claimedBy: 'w1',
        dedupeKey: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        processedAt: null,
        previousStatus: 'PENDING',
        previousLeaseExpiresAt: null,
      },
    ]);
    const claimed = await repository.claimBatch();
    expect(claimed).toHaveLength(1);
    expect(claimed[0].event.spaceId).toBe('proj-1');
    expect(
      (claimed[0].event as unknown as Record<string, unknown>).userId,
    ).toBe('user-1');
  });
});

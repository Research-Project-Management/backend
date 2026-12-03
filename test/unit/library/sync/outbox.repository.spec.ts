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
    expect(sql).toContain("to_jsonb(e) ->> 'actor_id'");
  });
});

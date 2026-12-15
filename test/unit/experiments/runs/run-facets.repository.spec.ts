import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import { RunFacetsRepository } from '@/modules/experiments/runs/run-facets.repository';

describe('RunFacetsRepository Single-Pass CTE Projection', () => {
  it('consolidates 9 facet queries into 1 single $queryRaw CTE call and maps sorted/deduped facets', async () => {
    const queryRaw = jest.fn().mockResolvedValue([
      {
        all_count: 14,
        starred_count: 3,
        benchmarks_count: 2,
        trash_count: 4,
        stalled_count: 1,
        devices: ['RTX 4090', 'A100', ' A100 '],
        tags: ['nlp', 'baseline', 'nlp'],
        metric_keys: ['accuracy', 'loss'],
        param_keys: ['batch_size', 'lr'],
      },
    ]);
    const count = jest.fn();
    const findMany = jest.fn();

    const prisma = fromPartial<PrismaService>({
      $queryRaw: queryRaw,
      experimentRun: {
        count,
        findMany,
      },
    });

    const repo = new RunFacetsRepository(prisma);
    const result = await repo.getFacets('11111111-1111-4111-8111-111111111111');

    // Pool-pressure proof: 9 -> 1 SQL round-trips
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(count).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();

    expect(result).toEqual({
      counts: {
        all: 14,
        starred: 3,
        benchmarks: 2,
        trash: 4,
        stalled: 1,
      },
      devices: ['A100', 'RTX 4090'],
      tags: ['nlp', 'baseline'],
      metricKeys: ['accuracy', 'loss'],
      paramKeys: ['batch_size', 'lr'],
    });
  });

  it('supports experimentId scoping and handles empty result rows safely', async () => {
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = fromPartial<PrismaService>({
      $queryRaw: queryRaw,
    });

    const repo = new RunFacetsRepository(prisma);
    const result = await repo.getFacets(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      counts: {
        all: 0,
        starred: 0,
        benchmarks: 0,
        trash: 0,
        stalled: 0,
      },
      devices: [],
      tags: [],
      metricKeys: [],
      paramKeys: [],
    });
  });
});

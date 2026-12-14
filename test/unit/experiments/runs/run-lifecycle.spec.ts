import { BadRequestException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { buildRunUpdatePatch } from '@/modules/experiments/runs/run-mutation.service';
import {
  isRunStalled,
  normalizeRunTags,
} from '@/modules/experiments/runs/domain/run.domain';
import {
  clusterDistributedRuns,
  evaluateRunFilterPredicates,
  parseDynamicSortBy,
  parseRunFilterExpression,
} from '@/modules/experiments/runs/domain/run-query.domain';
import type { RunRepository } from '@/modules/experiments/runs/run.repository';
import { RunService } from '@/modules/experiments/runs/run.service';

describe('Experiment Runs Lifecycle, Query DSL & Frozen Immutability', () => {
  describe('RunService', () => {
    it('rejects invalid completed -> running status transition and clears baseline when toggling', async () => {
      const clearBaselineInExperiment = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      const update = jest.fn().mockResolvedValue({ count: 1 });
      const findById = jest.fn().mockResolvedValue({
        id: 'run-1',
        spaceId: 'u-1',
        experimentId: 'exp-1',
        status: 'completed',
        startedAt: new Date('2026-12-06T00:00:00Z'),
        durationMs: 5000,
      });

      const repoMock: Partial<RunRepository> = {
        findById,
        clearBaselineInExperiment,
        update,
      };
      const runService = new RunService(repoMock as RunRepository);

      await expect(
        runService.update('u-1', 'run-1', { status: 'running' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await runService.update('u-1', 'run-1', { isBaseline: true });
      expect(clearBaselineInExperiment).toHaveBeenCalledWith('u-1', 'exp-1');
    });
  });

  it('normalizes run tags and detects stalled running leases accurately', () => {
    expect(
      normalizeRunTags(['  Camera Ready! ', 'Ablation', 'ablation', 'seed:42']),
    ).toEqual(['camera-ready', 'ablation', 'seed:42']);

    const started = new Date('2026-12-06T10:00:00Z');
    const recentBeat = new Date('2026-12-06T10:10:00Z');
    const now = new Date('2026-12-06T10:20:00Z');

    expect(
      isRunStalled({
        status: 'running',
        startedAt: started,
        lastHeartbeatAt: recentBeat,
        now,
        timeoutMs: 15 * 60 * 1000,
      }),
    ).toBe(false);

    expect(
      isRunStalled({
        status: 'running',
        startedAt: started,
        lastHeartbeatAt: started,
        now,
        timeoutMs: 15 * 60 * 1000,
      }),
    ).toBe(true);

    expect(
      isRunStalled({
        status: 'completed',
        startedAt: started,
        lastHeartbeatAt: started,
        now,
        timeoutMs: 1000,
      }),
    ).toBe(false);
  });

  it('blocks name, baseline, SOTA, sweep, and provenance edits on frozen runs', () => {
    const frozenRun = {
      status: 'completed' as const,
      startedAt: new Date('2026-12-01T00:00:00Z'),
      durationMs: 1000,
      isFrozen: true,
      name: 'paper-table-1',
    };

    expect(() => buildRunUpdatePatch(frozenRun, { name: 'renamed' })).toThrow(
      BadRequestException,
    );
    expect(() => buildRunUpdatePatch(frozenRun, { isBaseline: false })).toThrow(
      BadRequestException,
    );
    expect(() => buildRunUpdatePatch(frozenRun, { isSota: true })).toThrow(
      BadRequestException,
    );
    expect(() => buildRunUpdatePatch(frozenRun, { sweepId: null })).toThrow(
      BadRequestException,
    );

    // Non-scientific bookkeeping (notes, starred) remains permitted
    expect(() =>
      buildRunUpdatePatch(frozenRun, {
        isStarred: true,
        notes: 'camera-ready',
      }),
    ).not.toThrow();
  });

  it('parses scientific query expressions, blocks SQL injection keys, and clusters DDP ranks', () => {
    expect(parseDynamicSortBy('metric:val/loss')).toEqual({
      kind: 'metric',
      key: 'val/loss',
    });
    expect(parseDynamicSortBy('metric:loss; DROP TABLE runs--')).toEqual({
      kind: 'column',
      field: 'createdAt',
    });

    const preds = parseRunFilterExpression(
      'metrics.val_loss < 0.25 AND params.lr <= 0.001 AND tags CONTAINS ablation AND rank = 0',
    );
    expect(preds).toHaveLength(4);

    const matches = evaluateRunFilterPredicates(
      {
        status: 'completed',
        tags: ['camera-ready', 'ablation-v2'],
        nodeRank: 0,
        summaryMetrics: { val_loss: 0.19 },
        hyperparameters: { lr: 0.0005 },
      },
      preds,
    );
    expect(matches).toBe(true);

    const clustered = clusterDistributedRuns([
      {
        id: 'r-rank1',
        distributedGroup: 'ddp-job-1',
        worldSize: 4,
        nodeRank: 1,
      },
      {
        id: 'r-rank0',
        distributedGroup: 'ddp-job-1',
        worldSize: 4,
        nodeRank: 0,
      },
      { id: 'r-solo', distributedGroup: null, worldSize: 1, nodeRank: null },
    ]);
    expect(clustered).toHaveLength(2);
    const ddpCluster = clustered.find((c) => c.isDistributed);
    expect(ddpCluster?.primary.id).toBe('r-rank0');
    expect(ddpCluster?.worldSize).toBe(4);
  });
});

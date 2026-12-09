import { MessageType } from '@prisma/client';
import type { RedisCacheService } from '@/core';
import { ActivityListener } from '@/modules/project/insight/activity/listeners/activity.listener';
import type { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import type { ActivityService } from '@/modules/project/insight/activity/services/activity.service';
import { computeProjectSummary } from '@/modules/project/insight/analytics/domain/analytics-summary.domain';
import { buildMessageSnippet } from '@/modules/project/chat/services/chat-message.mapper';
import { buildPythonFluxSdkSource } from '@/modules/experiments/ingestion/domain/sdk-bundle.domain';

describe('Experiments Cross-Webapp Backend Connections', () => {
  it('routes project-scoped and personal-scoped experiment.* events through ActivityListener and invalidates analytics caches', async () => {
    const recorded: Array<Record<string, string | null | undefined>> = [];
    const invalidatedKeys: string[] = [];

    const activityStub: Pick<ActivityService, 'recordEvent'> = {
      recordEvent: async (event: DomainActivityEvent) => {
        recorded.push({
          entityType: event.entityType,
          entityId: event.entityId,
          actorId: event.actorId,
          projectId: event.projectId,
          verb: event.verb,
          field: event.field,
          newValue: event.newValue,
        });
        return undefined;
      },
    };

    const redisStub: Pick<RedisCacheService, 'del' | 'delPattern'> = {
      del: async (key: string) => {
        invalidatedKeys.push(key);
      },
      delPattern: async (pattern: string) => {
        invalidatedKeys.push(pattern);
      },
    };

    const listener = new ActivityListener(
      activityStub as ActivityService,
      redisStub as RedisCacheService,
    );

    // 1. Project-scoped experiment run logged
    await listener.handleExperimentEvents({
      entityId: 'run-uuid-1',
      actorId: 'user-uuid-1',
      spaceId: 'proj-uuid-1',
      verb: 'logged_run',
      field: 'run',
      newValue: 'ViT-Large Seed 42',
    });

    // 2. Personal-scoped experiment run frozen (spaceId === actorId -> projectId undefined)
    await listener.handleExperimentEvents({
      entityId: 'run-uuid-2',
      actorId: 'user-uuid-1',
      spaceId: 'user-uuid-1',
      verb: 'froze_run',
      field: 'run',
      newValue: 'Personal Baseline',
    });

    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toEqual({
      entityType: 'experiment',
      entityId: 'run-uuid-1',
      actorId: 'user-uuid-1',
      projectId: 'proj-uuid-1',
      verb: 'logged_run',
      field: 'run',
      newValue: 'ViT-Large Seed 42',
    });
    expect(recorded[1]).toEqual({
      entityType: 'experiment',
      entityId: 'run-uuid-2',
      actorId: 'user-uuid-1',
      projectId: undefined,
      verb: 'froze_run',
      field: 'run',
      newValue: 'Personal Baseline',
    });
    expect(invalidatedKeys.length).toBeGreaterThan(0);
  });

  it('includes experimentRunsCount and verifiedCapsulesCount in ProjectAnalyticsSummary assets', () => {
    const summary = computeProjectSummary(
      {
        projectId: 'proj-1',
        projectName: 'Lab Project',
        memberCount: 4,
        assets: {
          pagesCount: 3,
          openReviewComments: 1,
          libraryItemsCount: 12,
          annotationsCount: 9,
          experimentRunsCount: 24,
          verifiedCapsulesCount: 5,
        },
      },
      [],
      [],
      [],
      new Date('2026-12-07T12:00:00.000Z'),
    );

    expect(summary.assets.experimentRunsCount).toBe(24);
    expect(summary.assets.verifiedCapsulesCount).toBe(5);
  });

  it('formats shared experiment run chat attachments cleanly in conversation snippets', () => {
    const snippet = buildMessageSnippet('', MessageType.file, [
      {
        type: 'experiment_run',
        mimeType: 'application/x-flux-experiment-run',
        name: 'Llama-3-LoRA-Rank16',
        url: '/projects/p1/experiments?runId=r1',
      },
    ]);

    expect(snippet).toBe('[Experiment: Llama-3-LoRA-Rank16]');
  });

  it('embeds Colab, Kaggle, and Slurm HPC auto-detection into the downloadable Python SDK bundle', () => {
    const source = buildPythonFluxSdkSource('http://127.0.0.1:18300');
    expect(source).toContain('def _detect_compute_platform');
    expect(source).toContain('COLAB_RELEASE_TAG');
    expect(source).toContain('KAGGLE_KERNEL_RUN_TYPE');
    expect(source).toContain('SLURM_JOB_ID');
    expect(source).toContain('"computePlatform": _detect_compute_platform()');
  });
});

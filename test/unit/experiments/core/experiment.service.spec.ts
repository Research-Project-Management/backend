import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MessageType } from '@prisma/client';
import { fromPartial } from '@total-typescript/shoehorn';
import type {
  PrismaService,
  RedisCacheService,
  SpaceScopeService,
} from '@/core';
import { type AuthzService, Role } from '@/modules/identity/authz';
import { ExperimentsAccessService } from '@/modules/experiments/core/access.service';
import { ExperimentRepository } from '@/modules/experiments/core/experiment.repository';
import { ExperimentService } from '@/modules/experiments/core/experiment.service';
import { GovernanceController } from '@/modules/experiments/governance/governance.controller';
import type { GovernanceService } from '@/modules/experiments/governance/governance.service';
import type { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { ActivityListener } from '@/modules/project/insight/activity/listeners/activity.listener';
import type { ActivityService } from '@/modules/project/insight/activity/services/activity.service';
import { computeProjectSummary } from '@/modules/project/insight/analytics/domain/analytics-summary.domain';
import { buildMessageSnippet } from '@/modules/project/chat/services/chat-message.mapper';

describe('Experiments Core Service, Access & Cross-Webapp Integration', () => {
  describe('ExperimentsAccessService', () => {
    it('resolves "personal" alias through the owner-bound personal space', async () => {
      const upsert = jest
        .fn()
        .mockResolvedValue({ id: 'u-1', ownerUserId: 'u-1' });
      const prismaMock = fromPartial<PrismaService>({ space: { upsert } });
      const accessMock = fromPartial<AuthzService>({});
      const spaceScopeMock = fromPartial<SpaceScopeService>({
        resolvePersonalSpaceId: jest.fn().mockResolvedValue('u-1'),
      });
      const service = new ExperimentsAccessService(
        prismaMock,
        accessMock,
        spaceScopeMock,
      );

      const resolved = await service.resolveSpaceAccess('u-1', 'u-1', 'write');
      expect(resolved).toBe('u-1');
      expect(spaceScopeMock.resolvePersonalSpaceId).toHaveBeenCalledWith('u-1');
    });

    it('blocks project reviewer from write operations', async () => {
      const prismaMock = fromPartial<PrismaService>({
        space: {
          findFirst: jest.fn().mockResolvedValue({
            id: 's-proj',
            type: 'project',
            ownerUserId: null,
            projectId: 'p-1',
          }),
        },
      });
      const accessMock = fromPartial<AuthzService>({
        getRole: jest.fn().mockResolvedValue(Role.REVIEWER),
      });
      const service = new ExperimentsAccessService(prismaMock, accessMock);

      await expect(
        service.resolveSpaceAccess('u-reviewer', 'p-1', 'write'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('ExperimentService (Library Paper Backlink Filter)', () => {
    it('forwards paperRefId filter to ExperimentRepository.listBySpace', async () => {
      const listBySpace = jest.fn().mockResolvedValue([
        {
          id: 'exp-1',
          code: 'EXP-VIT',
          name: 'ViT Scaling',
          paperRefId: 'paper-42',
        },
      ]);
      const repoMock = fromPartial<ExperimentRepository>({ listBySpace });
      const service = new ExperimentService(repoMock);

      const res = await service.list('space-1', false, 'paper-42');
      expect(res).toHaveLength(1);
      expect(listBySpace).toHaveBeenCalledWith('space-1', false, 'paper-42');
    });
  });

  it('routes project-scoped and personal-scoped experiment.* events through ActivityListener and invalidates analytics caches', async () => {
    const recorded: Array<Record<string, string | null | undefined>> = [];
    const invalidatedKeys: string[] = [];

    const activityStub: Pick<ActivityService, 'recordEvent'> = {
      recordEvent: async (event: DomainActivityEvent) => {
        recorded.push({
          entityType: event.entityType,
          entityId: event.entityId,
          actorId: event.actorId,
          spaceId: event.spaceId,
          projectId: event.projectId,
          verb: event.verb,
          field: event.field,
          newValue: event.newValue,
        });
        return null;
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
      spaceId: 'proj-uuid-1',
      projectId: undefined,
      verb: 'logged_run',
      field: 'run',
      newValue: 'ViT-Large Seed 42',
    });
    expect(recorded[1]).toEqual({
      entityType: 'experiment',
      entityId: 'run-uuid-2',
      actorId: 'user-uuid-1',
      spaceId: 'user-uuid-1',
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

  it('matches both title and identifier in ExperimentRepository.listProjectWorkItems', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'wi-1',
        title: 'Tune learning rate',
        identifier: 'FLX-42',
        priority: 'high',
        completed: false,
      },
    ]);
    const repo = new ExperimentRepository(
      fromPartial<PrismaService>({ workItem: { findMany } }),
    );

    const items = await repo.listProjectWorkItems('proj-1', ' FLX-42 ');
    expect(items).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          spaceId: 'proj-1',
          OR: [
            { title: { contains: 'FLX-42', mode: 'insensitive' } },
            { identifier: { contains: 'FLX-42', mode: 'insensitive' } },
          ],
        }),
      }),
    );
  });

  it('validates and forwards sweep method filter in GovernanceController.listSweeps', async () => {
    const listSweeps = jest.fn().mockResolvedValue([]);
    const access = fromPartial<ExperimentsAccessService>({
      resolveSpaceAccess: jest.fn().mockResolvedValue('s-1'),
    });
    const controller = new GovernanceController(
      access,
      fromPartial<GovernanceService>({ listSweeps }),
    );

    await controller.listSweeps('u-1', 's-1', undefined, 'bayesian');
    expect(listSweeps).toHaveBeenCalledWith('s-1', undefined, 'bayesian');

    await expect(
      controller.listSweeps(
        'u-1',
        's-1',
        undefined,
        'unsupported' as Parameters<GovernanceController['listSweeps']>[3],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

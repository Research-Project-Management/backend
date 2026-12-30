import { fromPartial } from '@total-typescript/shoehorn';
import type { RedisCacheService } from '@/core';
import { ANALYTICS_REDIS_KEYS } from '@/modules/project/insight/analytics/constants/redis-keys.constant';
import { AnalyticsCacheInvalidationListener } from '@/modules/project/insight/analytics/listeners/analytics-cache-invalidation.listener';

describe('AnalyticsCacheInvalidationListener', () => {
  let delPattern: jest.Mock;
  let listener: AnalyticsCacheInvalidationListener;

  beforeEach(() => {
    delPattern = jest.fn().mockResolvedValue(undefined);
    const redisCache = fromPartial<RedisCacheService>({ delPattern });
    listener = new AnalyticsCacheInvalidationListener(redisCache);
  });

  it('invalidates project analytics cache on work-item.* events', async () => {
    await listener.handleWorkItemChanged({ projectId: 'proj-1' });

    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-1'),
    );
  });

  it('invalidates project and user analytics cache on project.* events', async () => {
    await listener.handleProjectChanged({
      entityId: 'proj-2',
      userId: 'user-1',
    });

    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-2'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.userPattern('user-1'),
    );
  });

  it('invalidates project analytics cache on paper.*, page.*, pages.*, and experiment.* events', async () => {
    await listener.handlePaperChanged({
      spaceId: 'proj-3',
      spaceType: 'project',
      actorId: 'user-1',
    });
    await listener.handlePageChanged({
      projectId: 'proj-4',
      spaceType: 'project',
      actorId: 'user-2',
    });
    await listener.handlePagesChanged({
      spaceId: 'proj-5',
      spaceType: 'project',
      actorId: 'user-3',
    });
    await listener.handleExperimentChanged({
      spaceId: 'proj-6',
      spaceType: 'project',
      actorId: 'user-4',
    });

    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-3'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-4'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-5'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-6'),
    );
  });

  it('skips project invalidation for explicitly personal events while invalidating user cache', async () => {
    await listener.handleExperimentChanged({
      spaceId: 'user-1',
      spaceType: 'personal',
      actorId: 'user-1',
    });

    expect(delPattern).not.toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('user-1'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.userPattern('user-1'),
    );
  });

  it('invalidates project analytics for milestone and library events', async () => {
    await listener.handleMilestoneChanged({ projectId: 'proj-7' });
    await listener.handleLibraryChanged({
      spaceId: 'proj-8',
      spaceType: 'project',
    });

    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-7'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-8'),
    );
  });

  it('invalidates analytics for state and nested pages events', async () => {
    await listener.handleStateChanged({ projectId: 'proj-9' });
    await listener.handlePagesChanged({ projectId: 'proj-10' });

    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-9'),
    );
    expect(delPattern).toHaveBeenCalledWith(
      ANALYTICS_REDIS_KEYS.projectPattern('proj-10'),
    );
  });
});

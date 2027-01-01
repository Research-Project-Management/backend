import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { ANALYTICS_REDIS_KEYS } from '../constants/redis-keys.constant';

interface AnalyticsCacheEvent {
  entityId?: string;
  projectId?: string;
  spaceId?: string;
  userId?: string;
  actorId?: string;
  space_type?: 'personal' | 'project';
  spaceType?: 'personal' | 'project';
}

@Injectable()
export class AnalyticsCacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  private async invalidateByEvent(
    event: AnalyticsCacheEvent,
    useEntityAsProjectFallback = false,
  ) {
    const resolvedSpaceProject =
      (event.space_type ?? event.spaceType) === 'project'
        ? event.spaceId
        : undefined;
    // Analytics result keys are scoped by canonical Space.id. Some domain
    // events still carry projectId as metadata, so invalidate every explicit
    // scope present instead of choosing one and leaving a stale cache behind.
    const scopeIds = Array.from(
      new Set(
        [
          resolvedSpaceProject,
          event.projectId,
          useEntityAsProjectFallback ? event.entityId : undefined,
        ].filter((id): id is string => Boolean(id)),
      ),
    );
    const userId = event.userId ?? event.actorId;

    const deletions: Promise<unknown>[] = [];
    for (const scopeId of scopeIds) {
      deletions.push(
        this.redisCache.delPattern(
          ANALYTICS_REDIS_KEYS.projectPattern(scopeId),
        ),
      );
    }
    if (userId) {
      deletions.push(
        this.redisCache.delPattern(ANALYTICS_REDIS_KEYS.userPattern(userId)),
      );
    }
    if (deletions.length > 0) {
      await Promise.all(deletions);
    }
  }

  @OnEvent('work-item.*', { async: true })
  async handleWorkItemChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('project.*', { async: true })
  async handleProjectChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event, true);
  }

  @OnEvent('paper.*', { async: true })
  async handlePaperChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('page.*', { async: true })
  async handlePageChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('pages.**', { async: true })
  async handlePagesChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('state.*', { async: true })
  async handleStateChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('experiment.*', { async: true })
  async handleExperimentChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('milestone.*', { async: true })
  async handleMilestoneChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }

  @OnEvent('library.**', { async: true })
  async handleLibraryChanged(event: AnalyticsCacheEvent) {
    await this.invalidateByEvent(event);
  }
}

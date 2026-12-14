import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { OVERVIEW_REDIS_KEYS } from '../constants/redis-keys.constant';

interface OverviewCacheEvent {
  entityId?: string;
  projectId?: string;
}

@Injectable()
export class OverviewCacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  @OnEvent('work-item.*', { async: true })
  async handleWorkItemChanged(event: OverviewCacheEvent) {
    if (event.projectId) {
      await this.redisCache.del(OVERVIEW_REDIS_KEYS.project(event.projectId));
    }
  }

  @OnEvent('project.*', { async: true })
  async handleProjectChanged(event: OverviewCacheEvent) {
    const pid = event.entityId || event.projectId;
    if (pid) {
      await this.redisCache.del(OVERVIEW_REDIS_KEYS.project(pid));
    }
  }
}

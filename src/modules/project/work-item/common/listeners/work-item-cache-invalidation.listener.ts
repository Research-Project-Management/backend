import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { WORK_ITEM_REDIS_KEYS } from '../constants/redis.constant';

interface WorkItemCacheEvent {
  entityId?: string;
  projectId?: string;
  spaceId?: string;
}

@Injectable()
export class WorkItemCacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  @OnEvent('work-item.*', { async: true })
  async handleWorkItemChanged(event: WorkItemCacheEvent) {
    if (event.projectId) {
      const workItemsKey = WORK_ITEM_REDIS_KEYS.projectWorkItems(
        event.projectId,
      );
      await this.redisCache.del(workItemsKey);
      await this.redisCache.delPattern(`${workItemsKey}*`);
      await this.redisCache.delPattern(
        `${WORK_ITEM_REDIS_KEYS.projectLabels(event.projectId)}*`,
      );
    }
    if (event.entityId) {
      await this.redisCache.del(WORK_ITEM_REDIS_KEYS.workItem(event.entityId));
    }
    if (event.spaceId) {
      await this.redisCache.delPattern(
        `${WORK_ITEM_REDIS_KEYS.labels(event.spaceId)}*`,
      );
    }
  }

  @OnEvent('project.*', { async: true })
  async handleProjectChanged(event: WorkItemCacheEvent) {
    const pid = event.entityId || event.projectId;
    if (pid) {
      const workItemsKey = WORK_ITEM_REDIS_KEYS.projectWorkItems(pid);
      await this.redisCache.del(workItemsKey);
      await this.redisCache.delPattern(`${workItemsKey}*`);
    }
  }
}

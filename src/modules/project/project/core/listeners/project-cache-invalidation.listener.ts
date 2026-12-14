import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { PROJECT_ACCESS_REDIS_KEYS } from '../../access/constants/redis.constant';
import { PROJECT_REDIS_KEYS } from '../constants/cache.constant';

interface ProjectCacheEvent {
  entityId?: string;
  projectId?: string;
  userId?: string;
  targetUserId?: string;
  verb?: string;
  oldValue?: string;
  newValue?: string;
}

@Injectable()
export class ProjectCacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  @OnEvent('project.*', { async: true })
  async handleProjectChanged(event: ProjectCacheEvent) {
    const pid = event.entityId || event.projectId;
    if (pid) {
      await this.redisCache.del(PROJECT_REDIS_KEYS.detail(pid));
    }
    if (event.userId) {
      await this.redisCache.del(PROJECT_REDIS_KEYS.userProjects(event.userId));
    }

    // Zero-Latency Stale Window Eviction: Immediately purge cached access contexts on membership changes
    const targetUserIds = [
      event.targetUserId,
      event.userId,
      event.verb === 'member_removed' ? event.oldValue : undefined,
      event.verb === 'member_added' ? event.newValue : undefined,
      event.verb === 'ownership_transferred' ? event.oldValue : undefined,
      event.verb === 'ownership_transferred' ? event.newValue : undefined,
    ].filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (pid && targetUserIds.length > 0) {
      for (const uid of targetUserIds) {
        await Promise.all([
          this.redisCache.del(PROJECT_ACCESS_REDIS_KEYS.context(pid, uid)),
          this.redisCache.del(PROJECT_ACCESS_REDIS_KEYS.role(pid, uid)),
          this.redisCache.del(PROJECT_ACCESS_REDIS_KEYS.permissions(pid, uid)),
        ]);
      }
    }
  }
}

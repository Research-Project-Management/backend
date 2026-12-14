import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from './cache.service';

@Injectable()
export class CacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  @OnEvent('cache.invalidate', { async: true })
  async handleManualInvalidation(payload: {
    pattern?: string;
    key?: string;
    userId?: string;
    spaceId?: string;
    projectId?: string;
  }) {
    if (payload.key) {
      await this.redisCache.del(payload.key);
    }
    if (payload.pattern) {
      await this.redisCache.delPattern(payload.pattern);
    }
    if (payload.userId) {
      await this.redisCache.delPattern(`*${payload.userId}*`);
    }
    if (payload.projectId) {
      await this.redisCache.delPattern(`*${payload.projectId}*`);
    }
    if (payload.spaceId) {
      await this.redisCache.delPattern(`*${payload.spaceId}*`);
    }
  }
}

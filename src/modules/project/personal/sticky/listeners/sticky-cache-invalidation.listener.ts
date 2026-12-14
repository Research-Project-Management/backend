import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { STICKY_REDIS_KEYS } from '../constants/redis-keys.constant';

interface StickyCacheEvent {
  userId?: string;
}

@Injectable()
export class StickyCacheInvalidationListener {
  constructor(private readonly redisCache: RedisCacheService) {}

  @OnEvent('sticky.*', { async: true })
  async handleStickyChanged(event: StickyCacheEvent) {
    if (event.userId) {
      await this.redisCache.del(STICKY_REDIS_KEYS.userStickies(event.userId));
    }
  }
}

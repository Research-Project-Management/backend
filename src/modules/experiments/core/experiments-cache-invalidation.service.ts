import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { ExperimentsCacheService } from './experiments-cache.service';

interface ExperimentsCacheEvent {
  spaceId?: string;
}

@Injectable()
export class ExperimentsCacheInvalidationListener {
  constructor(private readonly expCache: ExperimentsCacheService) {}

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, { async: true })
  async handleGroupChanged(event: ExperimentsCacheEvent) {
    if (event.spaceId) {
      await this.expCache.invalidateGroups(event.spaceId);
    }
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_CREATED, { async: true })
  async handleRunCreated(event: ExperimentsCacheEvent) {
    if (event.spaceId) {
      await this.expCache.invalidateFacets(event.spaceId);
    }
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED, { async: true })
  async handleRunUpdated(event: ExperimentsCacheEvent) {
    if (event.spaceId) {
      await this.expCache.invalidateFacets(event.spaceId);
    }
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_DELETED, { async: true })
  async handleRunDeleted(event: ExperimentsCacheEvent) {
    if (event.spaceId) {
      await this.expCache.invalidateFacets(event.spaceId);
    }
  }
}

import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { RedisCacheService } from '@/core';
import type { ResourceAccessPolicy } from '@/modules/project/project/access';
import type { StateMinimalDescriptor } from '@/modules/project/work-item/state/utils/state.util';
import type { CoreRepository } from '../core.repository';
import type { IdHandler } from '../handlers/id.handler';
import type { RankHandler } from '../handlers/rank.handler';
import type { CloneHandler } from '../handlers/clone.handler';
import type { EventHandler } from '../handlers/event.handler';
import type { WorkItemResponse } from '../types/core.types';

export interface CoreServiceHelperDeps {
  coreRepository: CoreRepository;
  idHandler: IdHandler;
  rankHandler: RankHandler;
  cloneHandler: CloneHandler;
  eventHandler: EventHandler;
  eventEmitter?: EventEmitter2;
  cache?: RedisCacheService;
  resourcePolicy?: ResourceAccessPolicy;
  inflightProjectQueries: Map<string, Promise<WorkItemResponse[]>>;
  invalidateCache: (projectId: string, workItemId?: string) => Promise<void>;
  resolveValidAssignees: (
    projectId: string,
    rawIds: string[],
  ) => Promise<string[]>;
  resolveStateAndCompletion: (options: {
    projectId: string;
    states?: StateMinimalDescriptor[];
    columnId?: string;
    completed?: boolean;
    isCreate: boolean;
    existingStateGroup?: string;
    existingColumnId?: string;
    existingCompleted?: boolean;
  }) => Promise<{ columnId?: string; isCompleted?: boolean }>;
  buildLabelLookup: (
    projectId: string | string[],
    labelIds: string[],
  ) => Promise<Map<string, { name: string; color: string }>>;
  resolveLabelTokensToNames: (
    projectId: string,
    rawLabels: string[],
  ) => Promise<string[]>;
}

import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RedisModule, PrismaModule } from '@/core';
import { ChatCacheService } from '@/modules/project/chat/services/chat-cache.service';
import { ChatService } from '@/modules/project/chat/services/chat.service';
import { CallPersistenceService } from '@/modules/project/call/services/call-persistence.service';
import { CallStateStoreService } from '@/modules/project/call/services/call-state-store.service';
import { CallService } from '@/modules/project/call/services/call.service';
import { IdentityFacade } from '@/modules/identity/identity.facade';
import { UserRepository } from '@/modules/identity/user/user.repository';
import {
  DocArchiveRepository,
  DocstoreRepository,
  DocstoreService,
  IDocPersistor,
} from '@/modules/pages/docstore';
import { AccessRepository } from '@/modules/project/project/access/access.repository';
import { AccessService } from '@/modules/project/project/access/access.service';
import { CALL_REALTIME_PORT } from '../ports/call';
import { CHAT_REALTIME_PORT } from '../ports/chat';
import { EXPERIMENTS_ACCESS_PORT } from '../ports/experiments';
import { WORK_ITEMS_ACCESS_PORT } from '../ports/work-items';
import { CallInProcessAdapter } from './call';
import { ChatInProcessAdapter } from './chat';
import { ExperimentsAccessAdapter } from './experiments';
import { RealtimeIdentityLookup } from './identity';
import { WorkItemsAccessAdapter } from './work-items';

@Global()
@Module({
  imports: [ConfigModule, PrismaModule, RedisModule],
  providers: [
    UserRepository,
    RealtimeIdentityLookup,
    { provide: IdentityFacade, useExisting: RealtimeIdentityLookup },
    AccessRepository,
    AccessService,
    WorkItemsAccessAdapter,
    { provide: WORK_ITEMS_ACCESS_PORT, useExisting: WorkItemsAccessAdapter },
    ExperimentsAccessAdapter,
    { provide: EXPERIMENTS_ACCESS_PORT, useExisting: ExperimentsAccessAdapter },
    ChatCacheService,
    ChatService,
    ChatInProcessAdapter,
    { provide: CHAT_REALTIME_PORT, useExisting: ChatInProcessAdapter },
    CallPersistenceService,
    CallStateStoreService,
    CallService,
    CallInProcessAdapter,
    { provide: CALL_REALTIME_PORT, useExisting: CallInProcessAdapter },
    DocstoreRepository,
    DocArchiveRepository,
    { provide: IDocPersistor, useExisting: DocArchiveRepository },
    DocstoreService,
  ],
  exports: [
    IdentityFacade,
    AccessService,
    DocstoreService,
    CHAT_REALTIME_PORT,
    CALL_REALTIME_PORT,
    WORK_ITEMS_ACCESS_PORT,
    EXPERIMENTS_ACCESS_PORT,
  ],
})
export class RealtimeServerAdaptersModule {}

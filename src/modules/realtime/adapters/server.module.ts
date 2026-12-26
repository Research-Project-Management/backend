import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RedisModule, PrismaModule, SpaceScopeService } from '@/core';
import { ChatCacheService } from '@/modules/project/chat/services/chat-cache.service';
import { ChatService } from '@/modules/project/chat/services/chat.service';
import { CallPersistenceService } from '@/modules/project/call/services/call-persistence.service';
import { CallStateStoreService } from '@/modules/project/call/services/call-state-store.service';
import { CallService } from '@/modules/project/call/services/call.service';
import { IdentityFacade } from '@/modules/identity/identity.facade';
import { UserCoreModule } from '@/modules/identity/user/user-core.module';
import {
  DocArchiveRepository,
  DocstoreRepository,
  DocstoreService,
  IDocPersistor,
} from '@/modules/pages/docstore';
import { AuthzServiceModule } from '@/modules/identity/authz';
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
  imports: [
    ConfigModule,
    PrismaModule,
    RedisModule,
    UserCoreModule,
    AuthzServiceModule,
  ],
  providers: [
    RealtimeIdentityLookup,
    SpaceScopeService,
    { provide: IdentityFacade, useExisting: RealtimeIdentityLookup },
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
    AuthzServiceModule,
    DocstoreService,
    CHAT_REALTIME_PORT,
    CALL_REALTIME_PORT,
    WORK_ITEMS_ACCESS_PORT,
    EXPERIMENTS_ACCESS_PORT,
  ],
})
export class RealtimeServerAdaptersModule {}

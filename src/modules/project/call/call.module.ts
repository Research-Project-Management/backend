import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ChatModule } from '@/modules/project/chat/chat.module';
import { CallController } from './controllers/call.controller';
import { CallPersistenceService } from './services/call-persistence.service';
import { CallService } from './services/call.service';
import { CallStateStoreService } from './services/call-state-store.service';
import { TurnService } from './services/turn.service';

@Module({
  imports: [ConfigModule, ChatModule],
  controllers: [CallController],
  providers: [
    CallPersistenceService,
    TurnService,
    CallStateStoreService,
    CallService,
  ],
  exports: [
    CallPersistenceService,
    TurnService,
    CallStateStoreService,
    CallService,
  ],
})
export class CallModule {}

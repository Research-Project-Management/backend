import { Module } from '@nestjs/common';
import { FilesModule } from '@/modules/files/files.module';
import { VerifiedEmailGuard } from '@/modules/identity/auth';
import { AuthzModule } from '@/modules/identity/authz';
import { AccessModule } from '../access/access.module';
import { EngineModule } from '../engine/engine.module';
import { ChatRepository } from './chat.repository';
import { ChatController } from './controllers/chat.controller';
import { PaperController } from './controllers/paper.controller';
import { SessionController } from './controllers/session.controller';
import { WorkspaceController } from './controllers/workspace.controller';
import { ChatService } from './services/chat.service';
import { PaperChatService } from './services/paper.service';
import { SessionService } from './services/session.service';
import { ThreadService } from './services/thread.service';
import { TitleService } from './services/title.service';

@Module({
  imports: [EngineModule, AccessModule, FilesModule, AuthzModule],
  controllers: [
    ChatController,
    PaperController,
    SessionController,
    WorkspaceController,
  ],
  providers: [
    ChatRepository,
    SessionService,
    TitleService,
    ChatService,
    ThreadService,
    PaperChatService,
    VerifiedEmailGuard,
  ],
})
export class ChatModule {}

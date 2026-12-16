import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { AuthzModule } from '@/modules/identity/authz';
import { HistoryController } from './history.controller';
import { HistoryRepository } from './history.repository';
import { HistoryService } from './history.service';

@Module({
  imports: [PrismaModule, AuthzModule],
  controllers: [HistoryController],
  providers: [HistoryRepository, HistoryService],
  exports: [HistoryService, HistoryRepository],
})
export class HistoryModule {}

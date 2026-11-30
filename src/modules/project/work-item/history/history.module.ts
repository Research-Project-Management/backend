import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { AccessModule } from '@/modules/project/project/access';
import { HistoryController } from './history.controller';
import { HistoryRepository } from './history.repository';
import { HistoryService } from './history.service';

@Module({
  imports: [PrismaModule, AccessModule],
  controllers: [HistoryController],
  providers: [HistoryRepository, HistoryService],
  exports: [HistoryService, HistoryRepository],
})
export class HistoryModule {}

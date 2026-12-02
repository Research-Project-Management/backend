import { Module } from '@nestjs/common';
import { ArchiveController } from './archive.controller';
import { ArchiveService } from './archive.service';
import { ArchiveRepository } from './archive.repository';
import { CoreRepository } from '../core/core.repository';
import { AccessModule } from '../access/access.module';
import {
  ArchiveStrategyRegistry,
  PageArchiveStrategy,
  WorkItemArchiveStrategy,
} from './strategies/archive-entity.strategy';

@Module({
  imports: [AccessModule],
  controllers: [ArchiveController],
  providers: [
    ArchiveService,
    ArchiveRepository,
    CoreRepository,
    WorkItemArchiveStrategy,
    PageArchiveStrategy,
    ArchiveStrategyRegistry,
  ],
  exports: [ArchiveService, ArchiveRepository, ArchiveStrategyRegistry],
})
export class ArchiveModule {}

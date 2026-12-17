import { Module } from '@nestjs/common';
import { ArchiveController } from './archive.controller';
import { WorkItemTrashController } from './trash.controller';
import { PersonalWorkItemArchiveController } from './personal-work-item-archive.controller';
import { ArchiveService } from './archive.service';
import { ArchiveRepository } from './archive.repository';
import { CoreRepository } from '../core/core.repository';
import { AuthzModule } from '@/modules/identity/authz';
import {
  ArchiveStrategyRegistry,
  WorkItemArchiveStrategy,
} from './strategies/archive-entity.strategy';

@Module({
  imports: [AuthzModule],
  controllers: [
    ArchiveController,
    PersonalWorkItemArchiveController,
    WorkItemTrashController,
  ],
  providers: [
    ArchiveService,
    ArchiveRepository,
    CoreRepository,
    WorkItemArchiveStrategy,
    ArchiveStrategyRegistry,
  ],
  exports: [ArchiveService, ArchiveRepository, ArchiveStrategyRegistry],
})
export class ArchiveModule {}

import { Module } from '@nestjs/common';
import { CoreController } from './core.controller';
import { CoreService } from './core.service';
import { CoreRepository } from './core.repository';
import { ArchiveModule } from '../archive/archive.module';
import { AccessModule } from '../access/access.module';
import { ProjectCacheInvalidationListener } from './listeners/project-cache-invalidation.listener';

@Module({
  imports: [AccessModule, ArchiveModule],
  controllers: [CoreController],
  providers: [CoreService, CoreRepository, ProjectCacheInvalidationListener],
  exports: [CoreService, CoreRepository],
})
export class CoreModule {}

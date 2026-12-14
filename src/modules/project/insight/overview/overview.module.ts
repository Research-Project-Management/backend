import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/project/project/access';
import { OverviewController } from './controllers/overview.controller';
import { OverviewCacheInvalidationListener } from './listeners/overview-cache-invalidation.listener';
import { OverviewService } from './overview.service';
import { OverviewRepository } from './repositories/overview.repository';

@Module({
  imports: [AccessModule],
  controllers: [OverviewController],
  providers: [
    OverviewService,
    OverviewRepository,
    OverviewCacheInvalidationListener,
  ],
  exports: [OverviewService, OverviewRepository],
})
export class OverviewModule {}

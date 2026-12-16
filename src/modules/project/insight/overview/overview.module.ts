import { Module } from '@nestjs/common';
import { AuthzModule } from '@/modules/identity/authz';
import { OverviewController } from './controllers/overview.controller';
import { OverviewCacheInvalidationListener } from './listeners/overview-cache-invalidation.listener';
import { OverviewService } from './overview.service';
import { OverviewRepository } from './repositories/overview.repository';

@Module({
  imports: [AuthzModule],
  controllers: [OverviewController],
  providers: [
    OverviewService,
    OverviewRepository,
    OverviewCacheInvalidationListener,
  ],
  exports: [OverviewService, OverviewRepository],
})
export class OverviewModule {}

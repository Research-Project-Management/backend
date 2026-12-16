import { Module } from '@nestjs/common';
import { AuthzModule } from '@/modules/identity/authz';
import { AnalyticsController } from './controllers/analytics.controller';
import { AnalyticsCacheInvalidationListener } from './listeners/analytics-cache-invalidation.listener';
import { AnalyticsRepository } from './repositories/analytics.repository';
import { AnalyticsService } from './services/analytics.service';

@Module({
  imports: [AuthzModule],
  controllers: [AnalyticsController],
  providers: [
    AnalyticsService,
    AnalyticsRepository,
    AnalyticsCacheInvalidationListener,
  ],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}

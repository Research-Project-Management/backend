import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/project/project/access';
import { AnalyticsController } from './controllers/analytics.controller';
import { AnalyticsCacheInvalidationListener } from './listeners/analytics-cache-invalidation.listener';
import { AnalyticsRepository } from './repositories/analytics.repository';
import { AnalyticsService } from './services/analytics.service';

@Module({
  imports: [AccessModule],
  controllers: [AnalyticsController],
  providers: [
    AnalyticsService,
    AnalyticsRepository,
    AnalyticsCacheInvalidationListener,
  ],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}

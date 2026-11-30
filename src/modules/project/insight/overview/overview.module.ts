import { Module } from '@nestjs/common';
import { OverviewController } from './overview.controller';
import { OverviewService } from './overview.service';
import { OverviewRepository } from './overview.repository';
import { AccessModule } from '@/modules/project/project/access';

@Module({
  imports: [AccessModule],
  controllers: [OverviewController],
  providers: [OverviewService, OverviewRepository],
  exports: [OverviewService, OverviewRepository],
})
export class OverviewModule {}

import { Module } from '@nestjs/common';
import { AccessModule } from '@/modules/project/project/access';
import { ActivityController } from './controllers/activity.controller';
import { ActivityListener } from './listeners/activity.listener';
import { ActivityRepository } from './repositories/activity.repository';
import { ActivityService } from './services/activity.service';

@Module({
  imports: [AccessModule],
  controllers: [ActivityController],
  providers: [ActivityService, ActivityRepository, ActivityListener],
  exports: [ActivityService],
})
export class ActivityModule {}

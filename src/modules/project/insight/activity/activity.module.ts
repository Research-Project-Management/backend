import { Module } from '@nestjs/common';
import { AuthzModule } from '@/modules/identity/authz';
import { ActivityController } from './controllers/activity.controller';
import { ActivityListener } from './listeners/activity.listener';
import { ActivityRepository } from './repositories/activity.repository';
import { ActivityService } from './services/activity.service';

@Module({
  imports: [AuthzModule],
  controllers: [ActivityController],
  providers: [ActivityService, ActivityRepository, ActivityListener],
  exports: [ActivityService],
})
export class ActivityModule {}

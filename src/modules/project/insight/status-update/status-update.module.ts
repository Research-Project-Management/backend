import { Module } from '@nestjs/common';
import { StatusUpdateController } from './status-update.controller';
import { StatusUpdateService } from './status-update.service';
import { StatusUpdateRepository } from './status-update.repository';
import { AccessModule } from '@/modules/project/project/access';

@Module({
  imports: [AccessModule],
  controllers: [StatusUpdateController],
  providers: [StatusUpdateService, StatusUpdateRepository],
  exports: [StatusUpdateService, StatusUpdateRepository],
})
export class StatusUpdateModule {}

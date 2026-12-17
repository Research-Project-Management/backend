import { Module } from '@nestjs/common';
import { ProjectUpdateController } from './status-update.controller';
import { ProjectUpdateService } from './status-update.service';
import { ProjectUpdateRepository } from './status-update.repository';
import { AuthzModule } from '@/modules/identity/authz';

@Module({
  imports: [AuthzModule],
  controllers: [ProjectUpdateController],
  providers: [ProjectUpdateService, ProjectUpdateRepository],
  exports: [ProjectUpdateService, ProjectUpdateRepository],
})
export class ProjectUpdateModule {}

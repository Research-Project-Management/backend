import { Module } from '@nestjs/common';
import { AccessCoreModule } from './access-core.module';
import { ProjectAccessGuard } from './guards/project-access.guard';
import { OperatorGuard } from './guards/operator.guard';
import { AccessController } from './access.controller';
import { ProjectResourceResolver } from './resolvers/project-resource.resolver';
import { AccessConfigService } from './config/access.config';
import { ResourceAccessPolicy } from './policies/resource-access.policy';

@Module({
  imports: [AccessCoreModule],
  controllers: [AccessController],
  providers: [
    ProjectAccessGuard,
    OperatorGuard,
    ProjectResourceResolver,
    AccessConfigService,
    ResourceAccessPolicy,
  ],
  exports: [
    AccessCoreModule,
    ProjectAccessGuard,
    OperatorGuard,
    ProjectResourceResolver,
    AccessConfigService,
  ],
})
export class AccessModule {}

import { Module } from '@nestjs/common';
import { LibraryModule } from '@/modules/library';
import { AuthzModule } from '@/modules/identity/authz';
import { ExperimentsAccessService } from './access.service';
import { ExperimentsCacheService } from './experiments-cache.service';
import { ExperimentRepository } from './experiment.repository';
import { ExperimentService } from './experiment.service';
import { ExperimentsController } from './experiments.controller';
import { ExperimentsCacheInvalidationListener } from './experiments-cache-invalidation.service';

@Module({
  imports: [LibraryModule, AuthzModule],
  controllers: [ExperimentsController],
  providers: [
    ExperimentsAccessService,
    ExperimentsCacheService,
    ExperimentRepository,
    ExperimentService,
    ExperimentsCacheInvalidationListener,
  ],
  exports: [
    AuthzModule,
    ExperimentsAccessService,
    ExperimentsCacheService,
    ExperimentService,
  ],
})
export class ExperimentsCoreModule {}

import { Module } from '@nestjs/common';
import { LibraryModule } from '@/modules/library';
import { ExperimentsAccessService } from './access.service';
import { ExperimentRepository } from './experiment.repository';
import { ExperimentService } from './experiment.service';
import { ExperimentsController } from './experiments.controller';

@Module({
  imports: [LibraryModule],
  controllers: [ExperimentsController],
  providers: [
    ExperimentsAccessService,
    ExperimentRepository,
    ExperimentService,
  ],
  exports: [ExperimentsAccessService, ExperimentService],
})
export class ExperimentsCoreModule {}

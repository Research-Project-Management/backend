import { Module } from '@nestjs/common';
import { ExperimentsArtifactsModule } from './artifacts/artifacts.module';
import { ExperimentsCoreModule } from './core/core.module';
import { EXPERIMENTS_FACADE, ExperimentsFacade } from './experiments.facade';
import { ExperimentsGovernanceModule } from './governance/governance.module';
import { ExperimentsIngestionModule } from './ingestion/ingestion.module';
import { ExperimentsRunsModule } from './runs/runs.module';

@Module({
  imports: [
    ExperimentsCoreModule,
    ExperimentsRunsModule,
    ExperimentsArtifactsModule,
    ExperimentsGovernanceModule,
    ExperimentsIngestionModule,
  ],
  providers: [
    ExperimentsFacade,
    { provide: EXPERIMENTS_FACADE, useExisting: ExperimentsFacade },
  ],
  exports: [ExperimentsFacade, EXPERIMENTS_FACADE],
})
export class ExperimentsModule {}

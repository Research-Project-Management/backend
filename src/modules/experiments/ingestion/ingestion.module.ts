import { Module } from '@nestjs/common';
import { FilesModule } from '@/modules/files/files.module';
import { ExperimentsCoreModule } from '../core/core.module';
import { ExperimentsGovernanceModule } from '../governance/governance.module';
import { ExperimentsRunsModule } from '../runs/runs.module';
import { IngestionController } from './ingestion.controller';
import { IngestionRepository } from './ingestion.repository';
import { IngestionService } from './ingestion.service';

@Module({
  imports: [
    ExperimentsCoreModule,
    ExperimentsRunsModule,
    ExperimentsGovernanceModule,
    FilesModule,
  ],
  controllers: [IngestionController],
  providers: [IngestionRepository, IngestionService],
  exports: [IngestionService],
})
export class ExperimentsIngestionModule {}

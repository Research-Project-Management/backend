import { Module } from '@nestjs/common';
import { ExperimentsRunsModule } from '../runs/runs.module';
import { ExperimentsCoreModule } from '../core/core.module';
import { GovernanceController } from './governance.controller';
import { GovernanceRepository } from './governance.repository';
import { GovernanceService } from './governance.service';

@Module({
  imports: [ExperimentsCoreModule, ExperimentsRunsModule],
  controllers: [GovernanceController],
  providers: [GovernanceRepository, GovernanceService],
  exports: [GovernanceRepository, GovernanceService],
})
export class ExperimentsGovernanceModule {}

import { Module } from '@nestjs/common';
import { ExperimentsCoreModule } from '../core/core.module';
import { AnalyticsService } from './analytics.service';
import { RunRepository } from './run.repository';
import { RunService } from './run.service';
import { RunsController } from './runs.controller';

@Module({
  imports: [ExperimentsCoreModule],
  controllers: [RunsController],
  providers: [RunRepository, RunService, AnalyticsService],
  exports: [RunRepository, RunService, AnalyticsService],
})
export class ExperimentsRunsModule {}

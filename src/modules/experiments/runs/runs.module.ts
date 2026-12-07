import { Module } from '@nestjs/common';
import { PageModule, StructureModule } from '@/modules/pages';
import { ExperimentsCoreModule } from '../core/core.module';
import { AnalyticsService } from './analytics.service';
import { RunFacetsRepository } from './run-facets.repository';
import { RunRepository } from './run.repository';
import { RunService } from './run.service';
import { RunsController } from './runs.controller';

@Module({
  imports: [ExperimentsCoreModule, PageModule, StructureModule],
  controllers: [RunsController],
  providers: [RunRepository, RunFacetsRepository, RunService, AnalyticsService],
  exports: [RunRepository, RunFacetsRepository, RunService, AnalyticsService],
})
export class ExperimentsRunsModule {}

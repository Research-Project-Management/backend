import { Module } from '@nestjs/common';
import { PageModule, StructureModule } from '@/modules/pages';
import { IntegrationsModule } from '@/modules/integrations/integrations.module';
import { ExperimentsCoreModule } from '../core/core.module';
import { AnalyticsService } from './analytics.service';
import { EvaluationsController } from './evaluations.controller';
import { EvaluationsRepository } from './evaluations.repository';
import { EvaluationsService } from './evaluations.service';
import { PageMacrosService } from './page-macros.service';
import { MetricChunksRepository } from './metric-chunks.service';
import { RunFacetsRepository } from './run-facets.repository';
import { RunMetricsRepository } from './run-metrics.repository';
import { RunQueryRepository } from './run-query.service';
import { RunRepository } from './run.repository';
import { RunService } from './run.service';
import { RunsController } from './runs.controller';

@Module({
  imports: [
    ExperimentsCoreModule,
    PageModule,
    StructureModule,
    IntegrationsModule,
  ],
  controllers: [RunsController, EvaluationsController],
  providers: [
    RunRepository,
    RunFacetsRepository,
    RunMetricsRepository,
    RunQueryRepository,
    MetricChunksRepository,
    EvaluationsRepository,
    RunService,
    EvaluationsService,
    AnalyticsService,
    PageMacrosService,
  ],
  exports: [
    RunRepository,
    RunFacetsRepository,
    RunQueryRepository,
    MetricChunksRepository,
    EvaluationsRepository,
    RunService,
    EvaluationsService,
    AnalyticsService,
    PageMacrosService,
  ],
})
export class ExperimentsRunsModule {}

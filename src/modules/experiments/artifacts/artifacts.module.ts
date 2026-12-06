import { Module } from '@nestjs/common';
import { FilesModule } from '@/modules/files/files.module';
import { ExperimentsCoreModule } from '../core/core.module';
import { ArtifactRepository } from './artifact.repository';
import { ArtifactService } from './artifact.service';
import { ArtifactsController } from './artifacts.controller';

@Module({
  imports: [ExperimentsCoreModule, FilesModule],
  controllers: [ArtifactsController],
  providers: [ArtifactRepository, ArtifactService],
  exports: [ArtifactService],
})
export class ExperimentsArtifactsModule {}

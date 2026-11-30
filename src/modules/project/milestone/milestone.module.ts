import { Module } from '@nestjs/common';
import { MilestoneController } from './milestone.controller';
import { MilestoneRepository } from './milestone.repository';
import { MilestoneService } from './milestone.service';
import { AccessModule } from '@/modules/project/project/access';

@Module({
  imports: [AccessModule],
  controllers: [MilestoneController],
  providers: [MilestoneService, MilestoneRepository],
  exports: [MilestoneService, MilestoneRepository],
})
export class MilestoneModule {}

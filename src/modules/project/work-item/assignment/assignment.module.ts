import { Module } from '@nestjs/common';
import { AssignmentController } from './assignment.controller';
import { AssignmentService } from './assignment.service';
import { AssignmentRepository } from './assignment.repository';
import { AccessModule } from '@/modules/project/project/access';

@Module({
  imports: [AccessModule],
  controllers: [AssignmentController],
  providers: [AssignmentService, AssignmentRepository],
  exports: [AssignmentService, AssignmentRepository],
})
export class AssignmentModule {}

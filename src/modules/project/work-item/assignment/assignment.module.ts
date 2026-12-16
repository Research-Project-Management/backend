import { Module } from '@nestjs/common';
import { AssignmentController } from './assignment.controller';
import { AssignmentService } from './assignment.service';
import { AssignmentRepository } from './assignment.repository';
import { AuthzModule } from '@/modules/identity/authz';

@Module({
  imports: [AuthzModule],
  controllers: [AssignmentController],
  providers: [AssignmentService, AssignmentRepository],
  exports: [AssignmentService, AssignmentRepository],
})
export class AssignmentModule {}

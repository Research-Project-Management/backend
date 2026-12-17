import { Module } from '@nestjs/common';
import { AuthzModule } from '@/modules/identity/authz';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ApprovalController } from './approval.controller';
import { ApprovalRepository } from './approval.repository';
import { ApprovalService } from './approval.service';

@Module({
  imports: [AuthzModule, EventEmitterModule],
  controllers: [ApprovalController],
  providers: [ApprovalRepository, ApprovalService],
  exports: [ApprovalService, ApprovalRepository],
})
export class ApprovalModule {}

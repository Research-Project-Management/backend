import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { AuthzModule } from '@/modules/identity/authz';
import { CloseoutController } from './closeout.controller';
import { CloseoutRepository } from './closeout.repository';
import { CloseoutService } from './closeout.service';

@Module({
  imports: [AuthzModule, EventEmitterModule],
  controllers: [CloseoutController],
  providers: [CloseoutRepository, CloseoutService],
  exports: [CloseoutService],
})
export class CloseoutModule {}

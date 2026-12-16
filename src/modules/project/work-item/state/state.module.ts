import { Module } from '@nestjs/common';
import { StateController } from './state.controller';
import { StateService } from './state.service';
import { StateRepository } from './state.repository';
import { AuthzModule } from '@/modules/identity/authz';

@Module({
  imports: [AuthzModule],
  controllers: [StateController],
  providers: [StateService, StateRepository],
  exports: [StateService, StateRepository],
})
export class StateModule {}

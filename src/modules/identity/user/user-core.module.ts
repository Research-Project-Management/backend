import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { UserRepository } from './user.repository';
import { UserService } from './user.service';

@Module({
  imports: [AuditModule],
  providers: [UserRepository, UserService],
  exports: [UserService, UserRepository],
})
export class UserCoreModule {}

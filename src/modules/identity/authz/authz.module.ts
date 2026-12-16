import { Module } from '@nestjs/common';
import { AuthzGuard } from './guards/authz.guard';
import { OperatorGuard } from './guards/operator.guard';
import { AuthzController } from './authz.controller';
import { AuthzConfigService } from './config/authz.config';
import { AuthzRepository } from './authz.repository';
import { AuthzService } from './authz.service';

@Module({
  providers: [AuthzRepository, AuthzService],
  exports: [AuthzRepository, AuthzService],
})
export class AuthzServiceModule {}

@Module({
  imports: [AuthzServiceModule],
  controllers: [AuthzController],
  providers: [AuthzGuard, OperatorGuard, AuthzConfigService],
  exports: [AuthzServiceModule, AuthzGuard, OperatorGuard, AuthzConfigService],
})
export class AuthzModule {}

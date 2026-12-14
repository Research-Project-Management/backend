/**
 * User Module
 * Provides user profile management, personal settings, resource statistics,
 * user search, and third-party identity bindings.
 */
import { Module } from '@nestjs/common';
import { UserController } from './user.controller';
import { UserCoreModule } from './user-core.module';

@Module({
  imports: [UserCoreModule],
  controllers: [UserController],
  exports: [UserCoreModule],
})
export class UserModule {}

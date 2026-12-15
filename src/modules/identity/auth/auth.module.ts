/**
 * Authentication (Authn) Module
 * Handles user authentication, credential verification, JWT lifecycle,
 * refresh token rotation, OAuth provider exchange, and password reset flows.
 */
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthGuard, JwtAuthGuard } from './guards/auth.guard';
import { VerifiedEmailGuard } from './guards/verified-email.guard';
import { RedisModule } from '@/core';
import { UserModule } from '../user/user.module';
import { AuditModule } from '../audit/audit.module';
import { DEFAULT_JWT_EXPIRES_IN } from '../core/constants/identity.constant';

@Module({
  imports: [
    RedisModule,
    UserModule,
    AuditModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET is required');
        }

        return {
          secret,
          signOptions: {
            expiresIn: (configService.get<string>('JWT_EXPIRES_IN') ||
              DEFAULT_JWT_EXPIRES_IN) as
              `${number}${'s' | 'm' | 'h' | 'd'}` | number,
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AuthRepository, AuthGuard, VerifiedEmailGuard],
  exports: [
    AuthService,
    AuthRepository,
    JwtModule,
    AuthGuard,
    VerifiedEmailGuard,
  ],
})
export class AuthModule {}

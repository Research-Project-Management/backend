import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';
import type { PrismaService, RedisCacheService } from '@/core';
import type { AuditService } from '@/modules/identity/audit/audit.service';
import type { AuthRepository } from '../auth.repository';
import type { UserService } from '../../user/user.service';
import type { UserSummaryResponseDto } from '../dto/response.dto';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface SessionSummary {
  id: string;
  userId: string;
  familyId: string | null;
  parentId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  deviceType: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  isRevoked: boolean;
}

export interface OAuthUserProfile {
  id: string;
  email?: string;
  name?: string;
  avatar?: string;
  provider: 'google' | 'github' | 'orcid';
}

export interface AuthTokenUserShape {
  id: string;
  email: string | null;
  status?: string;
  profile?: { name?: string | null; avatar?: string | null } | null;
}

export interface GenerateTokenOptions {
  familyId?: string;
  parentId?: string;
  userAgent?: string;
  ipAddress?: string;
  sessionId?: string;
}

interface FormatUserFn {
  (
    user: User & { profile?: { name: string; avatar: string | null } | null },
  ): UserSummaryResponseDto;
  (
    user:
      | (User & { profile?: { name: string; avatar: string | null } | null })
      | null
      | undefined,
  ): UserSummaryResponseDto | null;
  (
    user:
      | (User & {
          profile?: { name?: string | null; avatar?: string | null } | null;
        })
      | null
      | undefined,
  ): UserSummaryResponseDto | null;
}

export interface AuthHelperDeps {
  authnRepo: AuthRepository;
  userService: UserService;
  jwtService: JwtService;
  configService: ConfigService;
  redis: RedisCacheService;
  prisma: PrismaService;
  auditService: AuditService;
  logger: Logger;
  hashToken: (rawToken: string) => string;
  formatUser: FormatUserFn;
  getRefreshTokenExpiresAt: () => Date;
  signTokenPair: (
    user: AuthTokenUserShape,
    sessionId?: string,
  ) => Promise<TokenPair>;
  generateTokens: (
    user: AuthTokenUserShape,
    options?: GenerateTokenOptions,
  ) => Promise<TokenPair>;
  clearFailedLogins: (email: string) => Promise<void>;
}

import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  Logger,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { User, AuditOutcome, AuditSeverity } from '@prisma/client';

import { AuthRepository } from './auth.repository';
import { UserService } from '../user/user.service';
import { AuditService } from '../audit/audit.service';
import { AUDIT_ACTIONS } from '../audit/types/audit.type';
import { PrismaService, RedisCacheService } from '@/core';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import {
  AuthnResponseDto,
  TokenRefreshResponseDto,
  UserSummaryResponseDto,
} from './dto/response.dto';
import {
  DEFAULT_JWT_EXPIRES_IN,
  IDENTITY_REDIS_KEYS,
} from '../core/constants/identity.constant';
import type {
  AuthHelperDeps,
  AuthTokenUserShape,
  GenerateTokenOptions,
  OAuthUserProfile,
  SessionSummary,
  TokenPair,
} from './helpers/auth.helper-types';
import {
  authenticateOAuthProfile,
  buildGithubAuthUrl,
  buildGoogleAuthUrl,
  createOAuthExchangeTicketValue,
  createOAuthStateValue,
  exchangeOAuthTicketValue,
  processGithubCallback,
  processGoogleCallback,
  verifyOAuthStateValue,
} from './helpers/auth-oauth.helper';
import {
  executeLogoutFlow,
  executeRefreshFlow,
} from './helpers/auth-refresh.helper';
import {
  forgotPasswordFlow,
  listActiveSessionsFlow,
  registerUserWithVerification,
  resendVerificationFlow,
  resetPasswordFlow,
  revokeAllUserSessionsFlow,
  revokeOtherSessionsFlow,
  revokeSingleSessionFlow,
  verifyEmailTokenFlow,
} from './helpers/auth-account.helper';

export type { TokenPair, SessionSummary, OAuthUserProfile };

/**
 * Enterprise Authentication & Identity Service.
 * Manages user credentials, JWT lifecycle, Redis-backed OAuth state validation,
 * cryptographic token hashing, token family rotation, and breach reuse detection.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /** Precomputed valid bcrypt hash (cost 10) for constant-time comparisons */
  public static readonly DUMMY_BCRYPT_HASH =
    '$2b$10$m2xs6UaNy5sq47uxrDxq..Xo2fNvbkrH.MOrVSo2Vh6EOZBlztTRW';
  public static readonly MAX_CONSECUTIVE_LOGIN_FAILS = 5;
  public static readonly LOCKOUT_DURATION_SECONDS = 900; // 15 minutes
  public static readonly FAIL_WINDOW_SECONDS = 900; // 15 minutes

  constructor(
    private readonly authnRepo: AuthRepository,
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly redis: RedisCacheService,
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private buildDeps(): AuthHelperDeps {
    return {
      authnRepo: this.authnRepo,
      userService: this.userService,
      jwtService: this.jwtService,
      configService: this.configService,
      redis: this.redis,
      prisma: this.prisma,
      auditService: this.auditService,
      logger: this.logger,
      hashToken: (raw) => this.hashToken(raw),
      formatUser: ((u: Parameters<AuthService['formatUser']>[0]) =>
        this.formatUser(u)) as AuthHelperDeps['formatUser'],
      getRefreshTokenExpiresAt: () => this.getRefreshTokenExpiresAt(),
      signTokenPair: (user, sid) => this.signTokenPair(user, sid),
      generateTokens: (user, opts) => this.generateTokens(user, opts),
      clearFailedLogins: (email) => this.clearFailedLogins(email),
    };
  }

  async getAccountLockoutTtl(email: string): Promise<number> {
    const key = IDENTITY_REDIS_KEYS.accountLockout(email);
    const ttl = await this.redis.ttl(key);
    return ttl > 0 ? ttl : 0;
  }

  async recordFailedLogin(email: string): Promise<number> {
    const key = IDENTITY_REDIS_KEYS.loginFails(email);
    return this.redis.incrWithExpire(key, AuthService.FAIL_WINDOW_SECONDS);
  }

  async clearFailedLogins(email: string): Promise<void> {
    const failKey = IDENTITY_REDIS_KEYS.loginFails(email);
    const lockKey = IDENTITY_REDIS_KEYS.accountLockout(email);
    await Promise.all([this.redis.del(failKey), this.redis.del(lockKey)]);
  }

  async lockAccount(
    email: string,
    durationSeconds = AuthService.LOCKOUT_DURATION_SECONDS,
  ): Promise<void> {
    const key = IDENTITY_REDIS_KEYS.accountLockout(email);
    await this.redis.set(key, { lockedAt: Date.now() }, durationSeconds);
  }

  private async handleFailedLogin(
    email: string,
    reason: string,
    userId?: string,
  ): Promise<void> {
    await this.auditService.record({
      actorId: userId,
      action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
      outcome: AuditOutcome.failure,
      severity: AuditSeverity.warning,
      targetType: 'user',
      targetId: userId,
      metadata: { email, reason },
    });

    const currentFails = await this.recordFailedLogin(email);
    if (currentFails >= AuthService.MAX_CONSECUTIVE_LOGIN_FAILS) {
      await this.lockAccount(email, AuthService.LOCKOUT_DURATION_SECONDS);
      await this.auditService.record({
        actorId: userId,
        action: AUDIT_ACTIONS.AUTH_ACCOUNT_LOCKED,
        outcome: AuditOutcome.failure,
        severity: AuditSeverity.critical,
        targetType: 'user',
        targetId: userId,
        metadata: {
          email,
          consecutiveFails: currentFails,
          lockoutSeconds: AuthService.LOCKOUT_DURATION_SECONDS,
        },
      });
    }
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  formatUser(
    user: User & { profile?: { name: string; avatar: string | null } | null },
  ): UserSummaryResponseDto;
  formatUser(
    user:
      | (User & { profile?: { name: string; avatar: string | null } | null })
      | null
      | undefined,
  ): UserSummaryResponseDto | null;
  formatUser(
    user:
      | (User & {
          profile?: { name?: string | null; avatar?: string | null } | null;
        })
      | null
      | undefined,
  ): UserSummaryResponseDto | null {
    if (!user) return null;
    const { password: _password, profile, ...rest } = user;
    return {
      id: rest.id,
      email: rest.email,
      name: profile?.name ?? 'User',
      avatar: profile?.avatar ?? null,
      status: rest.status,
      isVerified: user.status === 'active',
      createdAt: rest.createdAt,
      updatedAt: rest.updatedAt,
    };
  }

  private getRefreshTokenExpiresAt(): Date {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);
    return expiresAt;
  }

  private async signTokenPair(
    user: AuthTokenUserShape,
    sessionId?: string,
  ): Promise<TokenPair> {
    const isVerified = user.status === 'active';
    const payload = {
      sub: user.id,
      id: user.id,
      ...(sessionId ? { sid: sessionId } : {}),
      email: user.email,
      name: user.profile?.name ?? 'User',
      status: user.status || 'active',
      isVerified,
    };

    const accessTokenSecret = this.configService.get<string>('JWT_SECRET');
    const refreshTokenSecret =
      this.configService.get<string>('JWT_REFRESH_SECRET');

    if (!accessTokenSecret || !refreshTokenSecret) {
      throw new UnauthorizedException(
        'JWT secrets are not configured in environment',
      );
    }
    if (refreshTokenSecret === accessTokenSecret) {
      throw new UnauthorizedException(
        'JWT_REFRESH_SECRET must differ from JWT_SECRET',
      );
    }

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        { ...payload, typ: 'access' },
        {
          secret: accessTokenSecret,
          expiresIn: (this.configService.get<string>('JWT_EXPIRES_IN') ||
            DEFAULT_JWT_EXPIRES_IN) as
            `${number}${'s' | 'm' | 'h' | 'd'}` | number,
        },
      ),
      this.jwtService.signAsync(
        { ...payload, typ: 'refresh' },
        {
          secret: refreshTokenSecret,
          expiresIn: (this.configService.get<string>(
            'JWT_REFRESH_EXPIRES_IN',
          ) || '30d') as `${number}${'s' | 'm' | 'h' | 'd'}` | number,
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  private async generateTokens(
    user: AuthTokenUserShape,
    options?: GenerateTokenOptions,
  ): Promise<TokenPair> {
    const sessionId = options?.sessionId || crypto.randomUUID();
    const { accessToken, refreshToken } = await this.signTokenPair(
      user,
      sessionId,
    );
    const expiresAt = this.getRefreshTokenExpiresAt();
    const tokenHash = this.hashToken(refreshToken);
    const familyId = options?.familyId || crypto.randomUUID();

    const session = await this.authnRepo.createSession({
      id: sessionId,
      userId: user.id,
      tokenHash,
      familyId,
      parentId: options?.parentId,
      expiresAt,
      userAgent: options?.userAgent,
      ipAddress: options?.ipAddress,
    });

    const sessionCacheKey = IDENTITY_REDIS_KEYS.session(session.id);
    await this.redis.set(
      sessionCacheKey,
      {
        userId: user.id,
        familyId,
        isValid: true,
        expiresAt: expiresAt.toISOString(),
        ipAddress: options?.ipAddress,
        userAgent: options?.userAgent,
      },
      30 * 24 * 3600,
    );

    return { accessToken, refreshToken };
  }

  async createOAuthState(): Promise<string> {
    return createOAuthStateValue(this.buildDeps());
  }

  async verifyOAuthState(state?: string): Promise<boolean> {
    return verifyOAuthStateValue(this.buildDeps(), state);
  }

  async createOAuthExchangeTicket(data: AuthnResponseDto): Promise<string> {
    return createOAuthExchangeTicketValue(this.buildDeps(), data);
  }

  async exchangeOAuthTicket(ticket: string): Promise<AuthnResponseDto> {
    return exchangeOAuthTicketValue(this.buildDeps(), ticket);
  }

  async getGoogleAuthUrl(): Promise<string> {
    return buildGoogleAuthUrl(this.buildDeps());
  }

  async handleGoogleCallback(
    code?: string,
    state?: string,
    error?: string,
  ): Promise<{ redirectUrl: string }> {
    return processGoogleCallback(this.buildDeps(), code, state, error);
  }

  async getGithubAuthUrl(): Promise<string> {
    return buildGithubAuthUrl(this.buildDeps());
  }

  async handleGithubCallback(
    code?: string,
    state?: string,
    error?: string,
  ): Promise<{ redirectUrl: string }> {
    return processGithubCallback(this.buildDeps(), code, state, error);
  }

  async handleOAuth(profile: OAuthUserProfile): Promise<AuthnResponseDto> {
    return authenticateOAuthProfile(this.buildDeps(), profile);
  }

  async registerUser(dto: RegisterDto): Promise<AuthnResponseDto> {
    return registerUserWithVerification(this.buildDeps(), dto);
  }

  async verifyEmail(rawToken: string): Promise<AuthnResponseDto> {
    return verifyEmailTokenFlow(this.buildDeps(), rawToken);
  }

  async resendVerification(email: string): Promise<{ message: string }> {
    return resendVerificationFlow(this.buildDeps(), email);
  }

  async login(dto: LoginDto): Promise<AuthnResponseDto> {
    const normalizedEmail = dto.email.toLowerCase().trim();

    const lockoutTtl = await this.getAccountLockoutTtl(normalizedEmail);
    if (lockoutTtl > 0) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'ACCOUNT_TEMPORARILY_LOCKED',
          message: `Too many failed login attempts. Account temporarily locked for security. Please try again in ${lockoutTtl} seconds.`,
          retryAfter: lockoutTtl,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.authnRepo.findUserByEmail(dto.email);
    if (!user || !user.password) {
      await bcrypt.compare(dto.password, AuthService.DUMMY_BCRYPT_HASH);
      await this.handleFailedLogin(
        normalizedEmail,
        'user_not_found_or_no_password',
      );
      throw new UnauthorizedException('Invalid email or password');
    }

    const isMatch = await bcrypt.compare(dto.password, user.password);
    if (!isMatch) {
      await this.handleFailedLogin(
        normalizedEmail,
        'password_mismatch',
        user.id,
      );
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.status === 'suspended') {
      await this.auditService.record({
        actorId: user.id,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        outcome: AuditOutcome.denied,
        severity: AuditSeverity.warning,
        targetType: 'user',
        targetId: user.id,
        metadata: {
          email: dto.email,
          status: user.status,
          reason: 'account_suspended',
        },
      });
      // Generic error: never confirm to the caller that the password was correct
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.status === 'deactivated') {
      await this.auditService.record({
        actorId: user.id,
        action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
        outcome: AuditOutcome.denied,
        severity: AuditSeverity.warning,
        targetType: 'user',
        targetId: user.id,
        metadata: {
          email: dto.email,
          status: user.status,
          reason: 'account_deactivated',
        },
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.clearFailedLogins(normalizedEmail);

    const tokens = await this.generateTokens(user);
    await this.auditService.record({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_LOGIN_SUCCESS,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.info,
      targetType: 'user',
      targetId: user.id,
      metadata: { method: 'password', isVerified: user.status === 'active' },
    });

    return {
      user: this.formatUser(user),
      ...tokens,
    };
  }

  async refresh(refreshToken: string): Promise<TokenRefreshResponseDto> {
    return executeRefreshFlow(this.buildDeps(), refreshToken);
  }

  async logout(refreshToken?: string): Promise<{ message: string }> {
    return executeLogoutFlow(this.buildDeps(), refreshToken);
  }

  async forgotPassword(email: string): Promise<{ message: string }> {
    return forgotPasswordFlow(this.buildDeps(), email);
  }

  async resetPassword(
    token: string,
    newPass: string,
  ): Promise<{ message: string }> {
    return resetPasswordFlow(this.buildDeps(), token, newPass);
  }

  async getActiveSessions(
    userId: string,
    currentSessionId?: string,
  ): Promise<SessionSummary[]> {
    return listActiveSessionsFlow(this.buildDeps(), userId, currentSessionId);
  }

  async revokeAllOtherSessions(
    userId: string,
    currentSessionId: string,
  ): Promise<{ revokedCount: number }> {
    return revokeOtherSessionsFlow(this.buildDeps(), userId, currentSessionId);
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    return revokeSingleSessionFlow(this.buildDeps(), userId, sessionId);
  }

  async revokeAllSessions(userId: string): Promise<{ revokedCount: number }> {
    return revokeAllUserSessionsFlow(this.buildDeps(), userId);
  }
}

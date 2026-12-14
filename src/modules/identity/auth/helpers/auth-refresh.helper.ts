import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuditOutcome, AuditSeverity } from '@prisma/client';
import * as crypto from 'crypto';
import { AUDIT_ACTIONS } from '../../audit/types/audit.type';
import { IDENTITY_REDIS_KEYS } from '../../core/constants/identity.constant';
import { TokenRefreshResponseDto } from '../dto/response.dto';
import type { AuthHelperDeps } from './auth.helper-types';

const GRACE_PERIOD_MS = 30_000;

async function findValidChildSession(deps: AuthHelperDeps, parentId: string) {
  return deps.prisma.refreshToken.findFirst({
    where: {
      parentId,
      isRevoked: false,
      expiresAt: { gt: new Date() },
    },
    include: {
      user: {
        include: {
          profile: {
            select: { name: true, avatar: true },
          },
        },
      },
    },
  });
}

export async function executeRefreshFlow(
  deps: AuthHelperDeps,
  refreshToken: string,
): Promise<TokenRefreshResponseDto> {
  if (!refreshToken) {
    throw new UnauthorizedException('Refresh token is required');
  }

  const tokenHash = deps.hashToken(refreshToken);

  let cached: TokenRefreshResponseDto | null | undefined;
  try {
    cached = await deps.redis.get<TokenRefreshResponseDto>(
      IDENTITY_REDIS_KEYS.graceToken(tokenHash),
    );
  } catch (_err) {
    // Redis offline or failed - fallback silently to database
  }
  if (cached) {
    deps.logger.debug(
      `Serving cached token refresh from Redis grace window (hash: ${tokenHash.slice(0, 8)}...)`,
    );
    return cached;
  }

  const tokenRecord = await deps.authnRepo.findRefreshToken(tokenHash);

  if (tokenRecord && (tokenRecord.isRevoked || tokenRecord.revokedAt)) {
    const revokedTime = tokenRecord.revokedAt
      ? new Date(tokenRecord.revokedAt).getTime()
      : 0;
    const isWithinGrace =
      revokedTime > 0 && Date.now() - revokedTime < GRACE_PERIOD_MS;

    if (isWithinGrace) {
      deps.logger.log(
        `Token refresh grace period active in database (familyId: ${tokenRecord.familyId}). Handling concurrent tab refresh safely.`,
      );

      if (tokenRecord.user.status !== 'active') {
        throw new ForbiddenException(`Account is ${tokenRecord.user.status}.`);
      }

      const childToken = await findValidChildSession(deps, tokenRecord.id);
      if (childToken) {
        const freshTokens = await deps.signTokenPair(childToken.user);
        const freshHash = deps.hashToken(freshTokens.refreshToken);

        await deps.authnRepo.createSession({
          userId: childToken.userId,
          tokenHash: freshHash,
          familyId: childToken.familyId,
          parentId: tokenRecord.id,
          expiresAt: deps.getRefreshTokenExpiresAt(),
        });

        const response: TokenRefreshResponseDto = {
          accessToken: freshTokens.accessToken,
          refreshToken: freshTokens.refreshToken,
          user: deps.formatUser(childToken.user),
        };

        try {
          await deps.redis.set(
            IDENTITY_REDIS_KEYS.graceToken(tokenHash),
            response,
            30,
          );
        } catch (_err) {
          // Redis error safely ignored
        }

        return response;
      }
    }

    if (tokenRecord.familyId) {
      await deps.authnRepo.revokeFamily(tokenRecord.familyId);
    } else {
      await deps.authnRepo.revokeAllUserTokens(tokenRecord.userId);
    }
    try {
      await deps.redis.set(
        IDENTITY_REDIS_KEYS.revoked(tokenRecord.userId),
        Date.now(),
        7 * 86400,
      );
    } catch (_err) {
      // Non-critical: Redis revocation write failure is tolerated
    }

    await deps.auditService.record({
      actorId: tokenRecord.userId,
      action: AUDIT_ACTIONS.AUTH_TOKEN_BREACH_DETECTED,
      outcome: AuditOutcome.failure,
      severity: AuditSeverity.critical,
      targetType: 'session',
      targetId: tokenRecord.id,
      metadata: {
        familyId: tokenRecord.familyId,
        reason: 'revoked_token_replay_outside_grace',
      },
    });

    throw new UnauthorizedException(
      'Compromised session detected. All sessions in this token family have been terminated. Please log in again.',
    );
  }

  if (!tokenRecord || tokenRecord.expiresAt < new Date()) {
    throw new UnauthorizedException('Refresh token is invalid or expired');
  }

  if (tokenRecord.user.status !== 'active') {
    await deps.auditService.record({
      actorId: tokenRecord.userId,
      action: AUDIT_ACTIONS.AUTH_TOKEN_REVOKED,
      outcome: AuditOutcome.denied,
      severity: AuditSeverity.warning,
      targetType: 'session',
      targetId: tokenRecord.id,
      metadata: {
        status: tokenRecord.user.status,
        reason: 'inactive_user_refresh_attempt',
      },
    });
    throw new ForbiddenException(
      `Account is ${tokenRecord.user.status}. Session has been terminated.`,
    );
  }

  const familyId = tokenRecord.familyId || crypto.randomUUID();
  const newSessionId = crypto.randomUUID();
  const newTokens = await deps.signTokenPair(tokenRecord.user, newSessionId);
  const newTokenHash = deps.hashToken(newTokens.refreshToken);

  try {
    await deps.authnRepo.rotateToken({
      newSessionId,
      oldTokenId: tokenRecord.id,
      newTokenHash,
      familyId,
      userId: tokenRecord.userId,
      expiresAt: deps.getRefreshTokenExpiresAt(),
    });
    await Promise.all([
      deps.redis.del(IDENTITY_REDIS_KEYS.session(tokenRecord.id)),
      deps.redis.set(
        IDENTITY_REDIS_KEYS.revokedSession(tokenRecord.id),
        Date.now(),
        3600,
      ),
    ]);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 25));
    let graceCached: TokenRefreshResponseDto | null | undefined;
    try {
      graceCached = await deps.redis.get<TokenRefreshResponseDto>(
        IDENTITY_REDIS_KEYS.graceToken(tokenHash),
      );
    } catch (_err) {
      // Fallback to database check
    }
    if (graceCached) {
      return graceCached;
    }

    const freshRecord = await deps.authnRepo.findRefreshToken(tokenHash);
    if (freshRecord && freshRecord.revokedAt) {
      const revokedTime = new Date(freshRecord.revokedAt).getTime();
      if (Date.now() - revokedTime < GRACE_PERIOD_MS) {
        const childToken = await findValidChildSession(deps, freshRecord.id);
        if (childToken) {
          const freshTokens = await deps.signTokenPair(
            childToken.user,
            childToken.id,
          );
          return {
            accessToken: freshTokens.accessToken,
            refreshToken: freshTokens.refreshToken,
            user: deps.formatUser(childToken.user),
          };
        }
      }
    }

    throw new UnauthorizedException('Refresh token is invalid or expired');
  }

  const response: TokenRefreshResponseDto = {
    accessToken: newTokens.accessToken,
    refreshToken: newTokens.refreshToken,
    user: deps.formatUser(tokenRecord.user),
  };

  try {
    await deps.redis.set(
      IDENTITY_REDIS_KEYS.graceToken(tokenHash),
      response,
      30,
    );
  } catch (_err) {
    // Redis optional cache write failure ignored safely
  }

  await deps.auditService.record({
    actorId: tokenRecord.userId,
    action: AUDIT_ACTIONS.AUTH_TOKEN_REFRESHED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'session',
    targetId: tokenRecord.id,
    metadata: { familyId },
  });

  return response;
}

export async function executeLogoutFlow(
  deps: AuthHelperDeps,
  refreshToken?: string,
): Promise<{ message: string }> {
  if (refreshToken) {
    const tokenHash = deps.hashToken(refreshToken);
    const tokenRecord = await deps.authnRepo.findRefreshToken(tokenHash);
    if (tokenRecord) {
      await deps.authnRepo.revokeToken(tokenRecord.id);
      await deps.redis.del(IDENTITY_REDIS_KEYS.session(tokenRecord.id));
      await deps.redis.set(
        IDENTITY_REDIS_KEYS.revokedSession(tokenRecord.id),
        Date.now(),
        3600,
      );

      await deps.auditService.record({
        actorId: tokenRecord.userId,
        action: AUDIT_ACTIONS.AUTH_LOGOUT,
        outcome: AuditOutcome.success,
        severity: AuditSeverity.info,
        targetType: 'session',
        targetId: tokenRecord.id,
      });
    }
  }
  return { message: 'Logged out successfully' };
}

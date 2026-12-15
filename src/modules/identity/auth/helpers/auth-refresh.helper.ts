import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuditOutcome, AuditSeverity } from '@prisma/client';
import * as crypto from 'crypto';
import { AUDIT_ACTIONS } from '../../audit/types/audit.type';
import {
  IDENTITY_REDIS_KEYS,
  REVOKED_SESSION_TTL_SECONDS,
} from '../../core/constants/identity.constant';
import { TokenRefreshResponseDto } from '../dto/response.dto';
import type { AuthHelperDeps } from './auth.helper-types';

const GRACE_PERIOD_MS = 30_000;

async function readGraceCache(
  deps: AuthHelperDeps,
  tokenHash: string,
): Promise<TokenRefreshResponseDto | null> {
  try {
    return (
      (await deps.redis.get<TokenRefreshResponseDto>(
        IDENTITY_REDIS_KEYS.graceToken(tokenHash),
      )) ?? null
    );
  } catch (_err) {
    // Redis offline: no grace replay available, caller falls back to 401
    return null;
  }
}

/** A cached grace response is only valid while its child session is live and the user is active. */
async function isGraceResponseValid(
  deps: AuthHelperDeps,
  cached: TokenRefreshResponseDto,
  parent: { userId: string },
): Promise<boolean> {
  const child = await deps.authnRepo.findRefreshToken(
    deps.hashToken(cached.refreshToken),
  );
  return Boolean(
    child &&
    child.userId === parent.userId &&
    !child.isRevoked &&
    !child.revokedAt &&
    child.expiresAt > new Date() &&
    child.user.status === 'active',
  );
}

export async function executeRefreshFlow(
  deps: AuthHelperDeps,
  refreshToken: string,
): Promise<TokenRefreshResponseDto> {
  if (!refreshToken) {
    throw new UnauthorizedException('Refresh token is required');
  }

  const tokenHash = deps.hashToken(refreshToken);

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

      // Serve ONLY the response cached by the winning rotation; never mint new
      // tokens/sessions from a replayed (already rotated) refresh token.
      const cached = await readGraceCache(deps, tokenHash);
      if (cached && (await isGraceResponseValid(deps, cached, tokenRecord))) {
        return cached;
      }
      throw new UnauthorizedException('Refresh token is invalid or expired');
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
        REVOKED_SESSION_TTL_SECONDS,
      ),
    ]);
  } catch {
    // Lost a concurrent rotation race: serve the winner's cached response only.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const graceCached = await readGraceCache(deps, tokenHash);
    if (
      graceCached &&
      (await isGraceResponseValid(deps, graceCached, tokenRecord))
    ) {
      return graceCached;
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
        REVOKED_SESSION_TTL_SECONDS,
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

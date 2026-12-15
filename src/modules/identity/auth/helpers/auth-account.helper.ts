import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuditOutcome, AuditSeverity, RefreshToken } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { AUDIT_ACTIONS } from '../../audit/types/audit.type';
import {
  IDENTITY_REDIS_KEYS,
  REVOKED_SESSION_TTL_SECONDS,
} from '../../core/constants/identity.constant';
import { RegisterDto } from '../dto/register.dto';
import { AuthnResponseDto } from '../dto/response.dto';
import type { AuthHelperDeps, SessionSummary } from './auth.helper-types';

export async function registerUserWithVerification(
  deps: AuthHelperDeps,
  dto: RegisterDto,
): Promise<AuthnResponseDto> {
  const existing = await deps.authnRepo.findUserByEmail(dto.email);
  if (existing) {
    throw new BadRequestException('Email is already registered');
  }

  const requireEmailVerification =
    process.env.REQUIRE_EMAIL_VERIFICATION === 'true';
  const hashedPassword = await bcrypt.hash(dto.password, 10);
  const user = await deps.authnRepo.createUser({
    email: dto.email.toLowerCase().trim(),
    password: hashedPassword,
    status: requireEmailVerification ? 'pending_verification' : 'active',
    settings: { create: {} },
    profile: {
      create: {
        name: dto.name || 'User',
        avatar: dto.avatar || null,
      },
    },
  });

  if (requireEmailVerification) {
    const tokenHash = deps.hashToken(crypto.randomBytes(32).toString('hex'));
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await deps.prisma.verificationToken.create({
      data: {
        userId: user.id,
        tokenHash,
        type: 'email_verification',
        expiresAt,
      },
    });
    await deps.auditService.record({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_EMAIL_VERIFICATION_REQUESTED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.info,
      targetType: 'user',
      targetId: user.id,
      metadata: { method: 'local_registration' },
    });
  }

  const tokens = await deps.generateTokens(user);
  return {
    user: deps.formatUser(user),
    ...tokens,
  };
}

export async function verifyEmailTokenFlow(
  deps: AuthHelperDeps,
  rawToken: string,
): Promise<AuthnResponseDto> {
  if (!rawToken || typeof rawToken !== 'string') {
    throw new BadRequestException('Verification token is required');
  }

  const tokenHash = deps.hashToken(rawToken.trim());
  const tokenRecord = await deps.prisma.verificationToken.findUnique({
    where: { tokenHash },
    include: {
      user: {
        include: {
          profile: { select: { name: true, avatar: true } },
        },
      },
    },
  });

  if (!tokenRecord) {
    throw new BadRequestException('Invalid or expired verification token');
  }

  if (tokenRecord.expiresAt < new Date()) {
    await deps.prisma.verificationToken.delete({
      where: { id: tokenRecord.id },
    });
    throw new BadRequestException(
      'Verification token has expired. Please request a new verification link.',
    );
  }

  const user = tokenRecord.user;
  const activatedUser = await deps.prisma.$transaction(async (tx) => {
    await tx.verificationToken.deleteMany({
      where: { userId: user.id, type: 'email_verification' },
    });

    return tx.user.update({
      where: { id: user.id },
      data: { status: 'active' },
      include: {
        profile: { select: { name: true, avatar: true } },
      },
    });
  });

  await deps.auditService.record({
    actorId: user.id,
    action: AUDIT_ACTIONS.AUTH_EMAIL_VERIFIED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: user.id,
    metadata: { method: 'token' },
  });

  const tokens = await deps.generateTokens(activatedUser);
  return {
    user: deps.formatUser(activatedUser),
    ...tokens,
  };
}

export async function resendVerificationFlow(
  deps: AuthHelperDeps,
  email: string,
): Promise<{ message: string }> {
  if (!email) {
    throw new BadRequestException('Email is required');
  }

  const user = await deps.authnRepo.findUserByEmail(email.toLowerCase().trim());
  if (!user || user.status !== 'pending_verification') {
    return {
      message:
        'If an account pending verification exists with this email, a verification link has been sent.',
    };
  }

  await deps.prisma.verificationToken.deleteMany({
    where: { userId: user.id, type: 'email_verification' },
  });

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = deps.hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await deps.prisma.verificationToken.create({
    data: {
      userId: user.id,
      tokenHash,
      type: 'email_verification',
      expiresAt,
    },
  });

  await deps.auditService.record({
    actorId: user.id,
    action: AUDIT_ACTIONS.AUTH_EMAIL_VERIFICATION_REQUESTED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: user.id,
    metadata: { method: 'resend' },
  });

  return {
    message:
      'If an account pending verification exists with this email, a verification link has been sent.',
  };
}

export async function forgotPasswordFlow(
  deps: AuthHelperDeps,
  email: string,
): Promise<{ message: string }> {
  const user = await deps.authnRepo.findUserByEmail(email);
  if (!user) {
    return {
      message:
        'If that email is registered, a password reset link has been sent.',
    };
  }

  const resetToken = crypto.randomBytes(32).toString('hex');
  const resetKey = IDENTITY_REDIS_KEYS.passwordReset(resetToken);
  await deps.redis.set(resetKey, { userId: user.id }, 900);

  await deps.auditService.record({
    actorId: user.id,
    action: AUDIT_ACTIONS.AUTH_PASSWORD_RESET_REQUESTED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: user.id,
  });

  return {
    message:
      'If that email is registered, a password reset link has been sent.',
  };
}

export async function resetPasswordFlow(
  deps: AuthHelperDeps,
  token: string,
  newPass: string,
): Promise<{ message: string }> {
  const resetKey = IDENTITY_REDIS_KEYS.passwordReset(token);
  const record = await deps.redis.get<{ userId: string }>(resetKey);

  if (!record?.userId) {
    throw new BadRequestException('Invalid or expired reset token');
  }

  const hashedPassword = await bcrypt.hash(newPass, 10);
  await deps.authnRepo.updateUserPassword(record.userId, hashedPassword);
  await deps.authnRepo.revokeAllUserTokens(record.userId);
  await deps.redis.set(
    IDENTITY_REDIS_KEYS.revoked(record.userId),
    Date.now(),
    7 * 86400,
  );
  await deps.redis.del(resetKey);

  const user = await deps.authnRepo.findUserById(record.userId);
  if (user?.email) {
    await deps.clearFailedLogins(user.email);
  }

  await deps.auditService.record({
    actorId: record.userId,
    action: AUDIT_ACTIONS.AUTH_PASSWORD_RESET_COMPLETED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: record.userId,
  });

  return { message: 'Password updated successfully' };
}

function formatSessionSummary(session: RefreshToken): SessionSummary {
  const { tokenHash: _tokenHash, ...safeSession } = session;
  return safeSession;
}

export async function listActiveSessionsFlow(
  deps: AuthHelperDeps,
  userId: string,
  currentSessionId?: string,
): Promise<SessionSummary[]> {
  const sessions = await deps.authnRepo.findActiveSessionsByUser(userId);
  return sessions.map((session) => ({
    ...formatSessionSummary(session),
    isCurrent: currentSessionId ? session.id === currentSessionId : false,
  }));
}

export async function revokeOtherSessionsFlow(
  deps: AuthHelperDeps,
  userId: string,
  currentSessionId: string,
): Promise<{ revokedCount: number }> {
  const revokedSessionIds = await deps.authnRepo.revokeOtherUserSessions(
    userId,
    currentSessionId,
  );

  if (revokedSessionIds.length > 0) {
    await Promise.all(
      revokedSessionIds.flatMap((sid) => [
        deps.redis.del(IDENTITY_REDIS_KEYS.session(sid)),
        deps.redis.set(
          IDENTITY_REDIS_KEYS.revokedSession(sid),
          Date.now(),
          REVOKED_SESSION_TTL_SECONDS,
        ),
      ]),
    );
  }

  await deps.auditService.record({
    actorId: userId,
    action: AUDIT_ACTIONS.AUTH_TOKEN_REVOKED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: userId,
    metadata: {
      count: revokedSessionIds.length,
      currentSessionId,
      scope: 'other_sessions',
    },
  });

  return { revokedCount: revokedSessionIds.length };
}

export async function revokeSingleSessionFlow(
  deps: AuthHelperDeps,
  userId: string,
  sessionId: string,
): Promise<void> {
  const revokedCount = await deps.authnRepo.revokeUserSession(
    userId,
    sessionId,
  );
  if (revokedCount === 0) {
    throw new NotFoundException('Session not found');
  }

  await deps.redis.del(IDENTITY_REDIS_KEYS.session(sessionId));
  await deps.redis.set(
    IDENTITY_REDIS_KEYS.revokedSession(sessionId),
    Date.now(),
    REVOKED_SESSION_TTL_SECONDS,
  );

  await deps.auditService.record({
    actorId: userId,
    action: AUDIT_ACTIONS.AUTH_TOKEN_REVOKED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'session',
    targetId: sessionId,
  });
}

export async function revokeAllUserSessionsFlow(
  deps: AuthHelperDeps,
  userId: string,
): Promise<{ revokedCount: number }> {
  const res = await deps.authnRepo.revokeAllUserTokens(userId);
  const count = res.count;
  await deps.redis.set(
    IDENTITY_REDIS_KEYS.revoked(userId),
    Date.now(),
    7 * 86400,
  );

  await deps.auditService.record({
    actorId: userId,
    action: AUDIT_ACTIONS.AUTH_TOKEN_REVOKED,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.warning,
    targetType: 'user',
    targetId: userId,
    metadata: { count, scope: 'all_sessions' },
  });

  return { revokedCount: count };
}

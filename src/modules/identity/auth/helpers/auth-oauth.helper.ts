import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AuthProvider,
  AuditOutcome,
  AuditSeverity,
  User,
} from '@prisma/client';
import * as crypto from 'crypto';
import { resolvePublicUrl } from '../../../../core/utils/public-urls';
import { AUDIT_ACTIONS } from '../../audit/types/audit.type';
import { IDENTITY_REDIS_KEYS } from '../../core/constants/identity.constant';
import { AuthnResponseDto } from '../dto/response.dto';
import type { AuthHelperDeps, OAuthUserProfile } from './auth.helper-types';

export async function createOAuthStateValue(
  deps: AuthHelperDeps,
): Promise<string> {
  const state = crypto.randomBytes(24).toString('hex');
  const key = IDENTITY_REDIS_KEYS.oauthState(state);
  await deps.redis.set(key, { createdAt: Date.now() }, 300); // 5 minutes TTL
  return state;
}

export async function verifyOAuthStateValue(
  deps: AuthHelperDeps,
  state?: string,
): Promise<boolean> {
  if (!state) return false;
  const key = IDENTITY_REDIS_KEYS.oauthState(state);
  const record = await deps.redis.get<{ createdAt: number }>(key);
  if (!record) return false;
  await deps.redis.del(key);
  return true;
}

export async function createOAuthExchangeTicketValue(
  deps: AuthHelperDeps,
  data: AuthnResponseDto,
): Promise<string> {
  const ticket = crypto.randomBytes(32).toString('hex');
  const key = IDENTITY_REDIS_KEYS.oauthTicket(ticket);
  await deps.redis.set(key, data, 60); // 60 seconds TTL
  return ticket;
}

export async function exchangeOAuthTicketValue(
  deps: AuthHelperDeps,
  ticket: string,
): Promise<AuthnResponseDto> {
  if (!ticket) {
    throw new UnauthorizedException('OAuth exchange ticket is required');
  }
  const key = IDENTITY_REDIS_KEYS.oauthTicket(ticket);
  const data = await deps.redis.get<AuthnResponseDto>(key);
  if (!data) {
    throw new UnauthorizedException(
      'OAuth exchange ticket is invalid or expired',
    );
  }
  await deps.redis.del(key);
  return data;
}

function resolveOAuthCallbackUrl(
  deps: AuthHelperDeps,
  provider: 'google' | 'github',
): string {
  const overrideKey =
    provider === 'google' ? 'GOOGLE_CALLBACK_URL' : 'GITHUB_CALLBACK_URL';
  const configuredOverride = deps.configService
    .get<string>(overrideKey)
    ?.trim();
  if (configuredOverride) {
    return configuredOverride;
  }
  const apiUrl = resolvePublicUrl(
    'API_URL',
    deps.configService.get<string>('API_URL'),
  );
  return `${apiUrl}/api/v1/auth/${provider}/callback`;
}

export async function buildGoogleAuthUrl(
  deps: AuthHelperDeps,
): Promise<string> {
  const clientId = deps.configService.get<string>('GOOGLE_CLIENT_ID');
  const redirectUri = resolveOAuthCallbackUrl(deps, 'google');
  const state = await createOAuthStateValue(deps);

  return (
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=' +
    clientId +
    '&redirect_uri=' +
    encodeURIComponent(redirectUri) +
    '&response_type=code&scope=' +
    encodeURIComponent('openid email profile') +
    '&state=' +
    encodeURIComponent(state) +
    '&access_type=offline&prompt=consent'
  );
}

export async function processGoogleCallback(
  deps: AuthHelperDeps,
  code?: string,
  state?: string,
  error?: string,
): Promise<{ redirectUrl: string }> {
  const clientUrl = resolvePublicUrl(
    'CLIENT_URL',
    deps.configService.get<string>('CLIENT_URL'),
  );

  if (error || !code) {
    return {
      redirectUrl: `${clientUrl}/login?error=${error || 'no_code'}`,
    };
  }

  const isValidState = await verifyOAuthStateValue(deps, state);
  if (!isValidState) {
    return {
      redirectUrl: `${clientUrl}/login?error=invalid_csrf_state`,
    };
  }

  try {
    const clientId = deps.configService.get<string>('GOOGLE_CLIENT_ID');
    const clientSecret = deps.configService.get<string>('GOOGLE_CLIENT_SECRET');
    const redirectUri = resolveOAuthCallbackUrl(deps, 'google');

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId || '',
        client_secret: clientSecret || '',
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenData.access_token) {
      deps.logger.error(
        `Google token exchange failed: ${tokenData.error || 'unknown'} - ${tokenData.error_description || JSON.stringify(tokenData)}`,
      );
      return {
        redirectUrl: `${clientUrl}/login?error=google_token_failed`,
      };
    }

    const userRes = await fetch(
      'https://www.googleapis.com/oauth2/v2/userinfo',
      {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      },
    );
    const googleUser = (await userRes.json()) as {
      id: string;
      email?: string;
      name?: string;
      picture?: string;
    };

    const result = await authenticateOAuthProfile(deps, {
      id: googleUser.id,
      email: googleUser.email,
      name: googleUser.name,
      avatar: googleUser.picture,
      provider: 'google',
    });

    const ticket = await createOAuthExchangeTicketValue(deps, result);
    return {
      redirectUrl: `${clientUrl}/auth/callback?code=${ticket}`,
    };
  } catch (err) {
    deps.logger.error(
      `Google OAuth failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { redirectUrl: `${clientUrl}/login?error=oauth_error` };
  }
}

export async function buildGithubAuthUrl(
  deps: AuthHelperDeps,
): Promise<string> {
  const clientId = deps.configService.get<string>('GITHUB_CLIENT_ID');
  const redirectUri = resolveOAuthCallbackUrl(deps, 'github');
  const state = await createOAuthStateValue(deps);

  return (
    'https://github.com/login/oauth/authorize?client_id=' +
    clientId +
    '&redirect_uri=' +
    encodeURIComponent(redirectUri) +
    '&scope=' +
    encodeURIComponent('user:email read:user') +
    '&state=' +
    encodeURIComponent(state)
  );
}

export async function processGithubCallback(
  deps: AuthHelperDeps,
  code?: string,
  state?: string,
  error?: string,
): Promise<{ redirectUrl: string }> {
  const clientUrl = resolvePublicUrl(
    'CLIENT_URL',
    deps.configService.get<string>('CLIENT_URL'),
  );

  if (error || !code) {
    return {
      redirectUrl: `${clientUrl}/login?error=${error || 'no_code'}`,
    };
  }

  const isValidState = await verifyOAuthStateValue(deps, state);
  if (!isValidState) {
    return {
      redirectUrl: `${clientUrl}/login?error=invalid_csrf_state`,
    };
  }

  try {
    const clientId = deps.configService.get<string>('GITHUB_CLIENT_ID');
    const clientSecret = deps.configService.get<string>('GITHUB_CLIENT_SECRET');
    const redirectUri = resolveOAuthCallbackUrl(deps, 'github');

    const tokenRes = await fetch(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: redirectUri,
        }),
      },
    );

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return {
        redirectUrl: `${clientUrl}/login?error=github_token_failed`,
      };
    }

    const userRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        'User-Agent': 'Flux-App',
      },
    });
    const githubUser = (await userRes.json()) as {
      id: number;
      login: string;
      name?: string;
      email?: string;
      avatar_url?: string;
    };

    let email = githubUser.email;
    if (!email) {
      const emailsRes = await fetch('https://api.github.com/user/emails', {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          'User-Agent': 'Flux-App',
        },
      });
      const emails = (await emailsRes.json()) as Array<{
        email: string;
        primary: boolean;
        verified?: boolean;
      }>;
      if (Array.isArray(emails)) {
        const verifiedEmails = emails.filter((ei) => ei.verified !== false);
        const primary = verifiedEmails.find((ei) => ei.primary);
        email = primary?.email || verifiedEmails[0]?.email;
      }
    }

    const result = await authenticateOAuthProfile(deps, {
      id: String(githubUser.id),
      email,
      name: githubUser.name || githubUser.login,
      avatar: githubUser.avatar_url,
      provider: 'github',
    });

    const ticket = await createOAuthExchangeTicketValue(deps, result);
    return {
      redirectUrl: `${clientUrl}/auth/callback?code=${ticket}`,
    };
  } catch (err) {
    deps.logger.error(
      `GitHub OAuth failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { redirectUrl: `${clientUrl}/login?error=oauth_error` };
  }
}

export async function authenticateOAuthProfile(
  deps: AuthHelperDeps,
  profile: OAuthUserProfile,
): Promise<AuthnResponseDto> {
  const providerEnum = profile.provider as AuthProvider;

  const federatedRecord = await deps.userService.findFederatedIdentity(
    providerEnum,
    profile.id,
  );

  let user: User;

  if (federatedRecord) {
    user = federatedRecord.user;
  } else {
    const existingUser = profile.email
      ? await deps.authnRepo.findUserByEmail(profile.email)
      : null;

    if (existingUser) {
      user = existingUser;
      if (user.status === 'pending_verification') {
        user = await deps.authnRepo.updateUser(user.id, {
          status: 'active',
          password: null,
        });
      }
    } else {
      if (!profile.email) {
        throw new BadRequestException(
          `A verified email address is required from ${profile.provider} to complete account registration.`,
        );
      }
      user = await deps.authnRepo.createUser({
        email: profile.email.toLowerCase(),
        status: 'active',
        settings: { create: {} },
        profile: {
          create: {
            name: profile.name || 'User',
            avatar: profile.avatar || null,
          },
        },
      });
    }

    await deps.userService.linkFederatedIdentity({
      userId: user.id,
      provider: providerEnum,
      providerSubjectId: profile.id,
      email: profile.email?.toLowerCase(),
      profileData: { name: profile.name, avatar: profile.avatar },
    });

    await deps.auditService.record({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_OAUTH_ACCOUNT_LINKED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.info,
      targetType: 'user',
      targetId: user.id,
      metadata: { provider: profile.provider },
    });
  }

  if (user.status !== 'active') {
    await deps.auditService.record({
      actorId: user.id,
      action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
      outcome: AuditOutcome.denied,
      severity: AuditSeverity.warning,
      targetType: 'user',
      targetId: user.id,
      metadata: { method: `oauth_${profile.provider}`, status: user.status },
    });
    if (user.status === 'suspended') {
      throw new ForbiddenException(
        'Account has been suspended. Please contact support.',
      );
    }
    if (user.status === 'deactivated') {
      throw new ForbiddenException('Account has been deactivated.');
    }
    throw new UnauthorizedException(`Account is ${user.status}.`);
  }

  const tokens = await deps.generateTokens(user);

  await deps.auditService.record({
    actorId: user.id,
    action: AUDIT_ACTIONS.AUTH_LOGIN_SUCCESS,
    outcome: AuditOutcome.success,
    severity: AuditSeverity.info,
    targetType: 'user',
    targetId: user.id,
    metadata: { method: `oauth_${profile.provider}` },
  });

  return {
    user: deps.formatUser(user),
    ...tokens,
  };
}

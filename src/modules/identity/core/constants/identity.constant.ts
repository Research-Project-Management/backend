/**
 * Redis cache key definitions for Identity & Authentication domain.
 * Provides consistent key formatting with TTLs for sessions and rate-limiting.
 */
/** Default access-token lifetime when JWT_EXPIRES_IN is unset. */
export const DEFAULT_JWT_EXPIRES_IN = '1h';

/**
 * TTL for revokedSession markers. Must be >= access token TTL so a revoked
 * session's access token cannot outlive its revocation marker.
 */
export const REVOKED_SESSION_TTL_SECONDS = 7 * 86400;

export const IDENTITY_REDIS_KEYS = {
  /** Active session cache: identity:session:{sessionId} */
  session: (sessionId: string): string => `identity:session:${sessionId}`,

  /** Specific revoked session: identity:revoked:session:{sessionId} */
  revokedSession: (sessionId: string): string =>
    `identity:revoked:session:${sessionId}`,

  /** User blacklist/revocation marker: identity:revoked:{userId} */
  revoked: (userId: string): string => `identity:revoked:${userId}`,

  /** OAuth state CSRF verification token: identity:oauth:state:{state} */
  oauthState: (state: string): string => `identity:oauth:state:${state}`,

  /** Password reset token cache: identity:reset:{token} */
  passwordReset: (token: string): string => `identity:reset:${token}`,

  /** Email verification token cache: identity:verify:{token} */
  emailVerify: (token: string): string => `identity:verify:${token}`,

  /** OAuth single-use exchange ticket cache: identity:oauth:ticket:{ticket} */
  oauthTicket: (ticket: string): string => `identity:oauth:ticket:${ticket}`,

  /** Refresh token rotation grace period cache: identity:grace:{tokenHash} */
  graceToken: (tokenHash: string): string => `identity:grace:${tokenHash}`,

  /** Consecutive failed login attempts counter: identity:auth:fails:{email} */
  loginFails: (email: string): string =>
    `identity:auth:fails:${email.toLowerCase().trim()}`,

  /** Temporary account lockout flag: identity:auth:locked:{email} */
  accountLockout: (email: string): string =>
    `identity:auth:locked:${email.toLowerCase().trim()}`,
} as const;

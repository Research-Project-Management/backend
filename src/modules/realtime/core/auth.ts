import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Socket } from 'socket.io';
import { RedisCacheService } from '@/core';
import { IdentityFacade } from '@/modules/identity/identity.facade';
import { IDENTITY_REDIS_KEYS } from '@/modules/identity/core/constants/identity.constant';
import { RealtimeConfigService } from './config';
import { RealtimeAuthRequiredException } from './errors';

export interface WsUserSession {
  userId: string;
  name: string;
  color?: string;
  avatar?: string;
  authenticated: boolean;
  /** Access token expiry (epoch seconds); sockets are disconnected when reached. */
  tokenExp?: number;
}

export type SocketIOMiddleware = (
  socket: Socket,
  next: (err?: Error) => void,
) => void | Promise<void>;

@Injectable()
export class WsAuthService implements OnModuleInit {
  private readonly logger = new Logger(WsAuthService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: RealtimeConfigService,
    @Optional() private readonly identityFacade?: IdentityFacade,
    @Optional() private readonly redis?: RedisCacheService,
  ) {}

  public onModuleInit(): void {
    // Fail-fast on startup if signing secret is absent or empty
    this.configService.getJwtSecret();
  }

  /**
   * Extracts token strictly from the Authorization Bearer header or the handshake auth.token payload.
   * Query string tokens are rejected to prevent credential leaks in logs.
   */
  public extractToken(client: Socket): string | null {
    const authHeader = client.handshake.headers?.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.substring(7).trim();
    }
    const tokenAuth = client.handshake.auth?.token;
    if (tokenAuth && typeof tokenAuth === 'string') {
      return tokenAuth.trim();
    }
    return null;
  }

  /**
   * Authenticates a WebSocket handshake.
   * Rejects missing, invalid, or expired credentials without fallback or anonymous sessions.
   */
  public async authenticateSocket(client: Socket): Promise<WsUserSession> {
    const token = this.extractToken(client);
    if (!token) {
      throw new RealtimeAuthRequiredException('Authentication required');
    }

    const secret = this.configService.getJwtSecret();
    let payload: Record<string, unknown>;
    try {
      payload = await this.jwtService.verifyAsync(token, {
        secret,
      });
    } catch (err: unknown) {
      this.logger.debug(
        `Socket ${client.id} failed JWT verification: ${(err as Error)?.message}`,
      );
      throw new RealtimeAuthRequiredException('Authentication required');
    }

    if (payload.typ !== 'access') {
      throw new RealtimeAuthRequiredException(
        'Authentication required: invalid token type',
      );
    }

    const userId = payload.sub || payload.id;
    if (!userId || typeof userId !== 'string') {
      throw new RealtimeAuthRequiredException(
        'Authentication required: invalid token subject',
      );
    }

    await this.assertNotRevoked(userId, payload);

    const rawName = payload.name || payload.email;
    let userName =
      typeof rawName === 'string' && rawName ? rawName : 'Collaborator';
    let userAvatar: string | undefined =
      typeof payload.avatar === 'string' && payload.avatar
        ? payload.avatar
        : undefined;

    if (this.identityFacade) {
      const activeUser = await this.identityFacade
        .validateUser(userId)
        .catch(() => null);
      if (!activeUser) {
        throw new RealtimeAuthRequiredException(
          'Authentication required: user is inactive or suspended',
        );
      }
      userName = activeUser.name || userName;
      userAvatar = activeUser.avatar ?? userAvatar;
    }

    return {
      userId,
      name: userName,
      ...(userAvatar ? { avatar: userAvatar } : {}),
      authenticated: true,
      ...(typeof payload.exp === 'number' ? { tokenExp: payload.exp } : {}),
    };
  }

  /** Mirrors the HTTP AuthGuard revocation check (session + user-wide markers). */
  private async assertNotRevoked(
    userId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.redis) return;
    const sessionId = typeof payload.sid === 'string' ? payload.sid : undefined;
    const iat = typeof payload.iat === 'number' ? payload.iat : 0;
    let revoked = false;
    try {
      const [sessionRevoked, revokedAt] = await Promise.all([
        sessionId
          ? this.redis.get<string | number>(
              IDENTITY_REDIS_KEYS.revokedSession(sessionId),
            )
          : Promise.resolve(null),
        this.redis.get<number>(IDENTITY_REDIS_KEYS.revoked(userId)),
      ]);
      revoked =
        Boolean(sessionRevoked) ||
        Boolean(revokedAt && iat * 1000 <= revokedAt);
    } catch (err: unknown) {
      // Redis outage: match HTTP guard behaviour (non-blocking).
      this.logger.warn(
        `Revocation check skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (revoked) {
      throw new RealtimeAuthRequiredException(
        'Authentication required: session revoked',
      );
    }
  }
}

/**
 * Socket.IO Namespace Middleware.
 * Authenticates the connection before the socket is admitted and attaches WsUserSession.
 */
export function createWsConnectionMiddleware(
  authService: WsAuthService,
): SocketIOMiddleware {
  return async (socket: Socket, next: (err?: Error) => void): Promise<void> => {
    try {
      const session = await authService.authenticateSocket(socket);
      if (!session || !session.authenticated) {
        return next(
          new RealtimeAuthRequiredException('Authentication required'),
        );
      }

      socket.data = {
        ...((socket.data as Record<string, unknown> | undefined) ?? {}),
        ...session,
      };

      scheduleExpiryDisconnect(socket, session.tokenExp);
      next();
    } catch (err: unknown) {
      if (err instanceof Error) {
        return next(err);
      }
      return next(new RealtimeAuthRequiredException());
    }
  };
}

/** Disconnects the socket when its access token expires. */
export function scheduleExpiryDisconnect(
  socket: Socket,
  tokenExp: number | undefined,
): void {
  if (typeof tokenExp !== 'number') return;
  const MAX_TIMEOUT_MS = 2_147_483_647;
  const delay = Math.min(
    Math.max(tokenExp * 1000 - Date.now(), 0),
    MAX_TIMEOUT_MS,
  );
  const timer = setTimeout(() => {
    socket.disconnect(true);
  }, delay);
  timer.unref?.();
  socket.once?.('disconnect', () => clearTimeout(timer));
}

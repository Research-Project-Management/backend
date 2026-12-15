import { fromPartial } from '@total-typescript/shoehorn';
import type { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import type { RedisCacheService } from '@/core';
import { WsAuthService } from '@/modules/realtime/core/auth';
import type { RealtimeConfigService } from '@/modules/realtime/core/config';
import { scheduleExpiryDisconnect } from '@/modules/realtime/core/auth';

describe('WsAuthService', () => {
  const makeClient = () =>
    fromPartial<Socket>({
      id: 's1',
      handshake: { headers: {}, auth: { token: 'tok' } },
    });

  const build = (
    payload: Record<string, unknown>,
    redisValues: Record<string, unknown> = {},
  ) => {
    const jwt = fromPartial<JwtService>({
      verifyAsync: jest.fn().mockResolvedValue(payload),
    });
    const config = fromPartial<RealtimeConfigService>({
      getJwtSecret: () => 'secret',
    });
    const redis = fromPartial<RedisCacheService>({
      get: jest.fn(async (key: string) => redisValues[key] ?? null),
    });
    return new WsAuthService(jwt, config, undefined, redis);
  };

  it('accepts a valid access token', async () => {
    const svc = build({ sub: 'u1', typ: 'access', sid: 'sid1', iat: 10 });
    await expect(svc.authenticateSocket(makeClient())).resolves.toMatchObject({
      userId: 'u1',
      authenticated: true,
    });
  });

  it('rejects refresh tokens', async () => {
    const svc = build({ sub: 'u1', typ: 'refresh' });
    await expect(svc.authenticateSocket(makeClient())).rejects.toThrow();
  });

  it('rejects revoked sessions', async () => {
    const svc = build(
      { sub: 'u1', typ: 'access', sid: 'sid1', iat: 10 },
      { 'identity:revoked:session:sid1': 1 },
    );
    await expect(svc.authenticateSocket(makeClient())).rejects.toThrow();
  });

  it('rejects tokens issued before a user-wide revocation', async () => {
    const svc = build(
      { sub: 'u1', typ: 'access', iat: 10 },
      { 'identity:revoked:u1': 20_000 },
    );
    await expect(svc.authenticateSocket(makeClient())).rejects.toThrow();
  });
});

describe('scheduleExpiryDisconnect', () => {
  afterEach(() => jest.useRealTimers());

  it('disconnects the socket at token expiry', () => {
    jest.useFakeTimers();
    const disconnect = jest.fn();
    const socket = fromPartial<Socket>({ disconnect, once: jest.fn() });
    scheduleExpiryDisconnect(socket, Math.floor(Date.now() / 1000) + 5);
    jest.advanceTimersByTime(6000);
    expect(disconnect).toHaveBeenCalledWith(true);
  });
});

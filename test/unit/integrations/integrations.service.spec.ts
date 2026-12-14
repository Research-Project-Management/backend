import { BadRequestException, NotFoundException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { RedisCacheService } from '@/core';
import type { FilestoreService } from '@/modules/pages/filestore';
import type { IntegrationsRepository } from '@/modules/integrations/integrations.repository';
import { IntegrationsService } from '@/modules/integrations/integrations.service';
import type { GithubProvider } from '@/modules/integrations/providers/github.provider';
import type { MendeleyProvider } from '@/modules/integrations/providers/mendeley.provider';
import type { ZoteroProvider } from '@/modules/integrations/providers/zotero.provider';

describe('IntegrationsService', () => {
  const USER_ID = '01920b92-1111-7111-8111-111111111111';

  function createService(overrides?: {
    repo?: Partial<IntegrationsRepository>;
    redis?: Partial<RedisCacheService>;
    zotero?: Partial<ZoteroProvider>;
    mendeley?: Partial<MendeleyProvider>;
    github?: Partial<GithubProvider>;
  }) {
    const repo = fromPartial<IntegrationsRepository>({
      findAllUserConnections: jest.fn().mockResolvedValue([]),
      findConnection: jest.fn().mockResolvedValue(null),
      upsertConnection: jest.fn().mockResolvedValue({}),
      ...overrides?.repo,
    });
    const zoteroProvider = fromPartial<ZoteroProvider>({
      provider: 'zotero',
      initiateOAuth: jest.fn(),
      handleCallback: jest.fn(),
      ...overrides?.zotero,
    });
    const mendeleyProvider = fromPartial<MendeleyProvider>({
      provider: 'mendeley',
      initiateOAuth: jest.fn(),
      handleCallback: jest.fn(),
      ...overrides?.mendeley,
    });
    const githubProvider = fromPartial<GithubProvider>({
      provider: 'github',
      initiateOAuth: jest.fn(),
      handleCallback: jest.fn(),
      ...overrides?.github,
    });
    const filestore = fromPartial<FilestoreService>({});
    const redis = overrides?.redis
      ? fromPartial<RedisCacheService>(overrides.redis)
      : undefined;

    const service = new IntegrationsService(
      repo,
      zoteroProvider,
      mendeleyProvider,
      githubProvider,
      filestore,
      undefined,
      undefined,
      redis,
    );

    return {
      service,
      repo,
      zoteroProvider,
      mendeleyProvider,
      githubProvider,
    };
  }

  it('returns status summaries for all 4 providers including needsReconnect detection', async () => {
    const connectedAt = new Date('2026-01-10T00:00:00.000Z');
    const { service } = createService({
      repo: {
        findAllUserConnections: jest.fn().mockResolvedValue([
          fromPartial({
            provider: 'zotero',
            status: 'connected',
            accountName: 'Ada Lab',
            accountEmail: 'ada@flux.app',
            authFailedAt: null,
            connectedAt,
            lastSyncedAt: null,
          }),
          fromPartial({
            provider: 'github',
            status: 'expired',
            accountName: 'ada-gh',
            authFailedAt: connectedAt,
            connectedAt,
          }),
        ]),
      },
    });

    const statuses = await service.getStatus(USER_ID);
    expect(statuses).toHaveLength(4);

    const zotero = statuses.find((s) => s.provider === 'zotero');
    const github = statuses.find((s) => s.provider === 'github');
    const mendeley = statuses.find((s) => s.provider === 'mendeley');

    expect(zotero).toMatchObject({
      status: 'connected',
      accountName: 'Ada Lab',
      needsReconnect: false,
    });
    expect(github).toMatchObject({
      status: 'expired',
      needsReconnect: true,
    });
    expect(mendeley).toMatchObject({
      status: 'revoked',
      needsReconnect: false,
    });
  });

  it('validates redirectUri protocol/origin and caches OAuth state on initiateOAuth', async () => {
    const redisSet = jest.fn().mockResolvedValue('OK');
    const initiateOAuth = jest.fn().mockResolvedValue({
      authUrl: 'https://github.com/login/oauth/authorize?state=st-1',
      state: 'st-1',
    });

    const { service } = createService({
      redis: { set: redisSet },
      github: { initiateOAuth },
    });

    await expect(
      service.initiateOAuth(USER_ID, 'github', 'javascript:alert(1)'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.initiateOAuth(USER_ID, 'github', 'not-a-url'),
    ).rejects.toThrow(BadRequestException);

    const result = await service.initiateOAuth(
      USER_ID,
      'github',
      'http://localhost:18300/api/v1/integrations/github/callback',
    );
    expect(result.state).toBe('st-1');
    expect(redisSet).toHaveBeenCalledWith(
      expect.stringContaining('st-1'),
      JSON.stringify({ userId: USER_ID, provider: 'github' }),
      900,
    );
  });

  it('rejects OAuth callback with provider mismatch or missing user session and throws NotFoundException on unsupported provider', async () => {
    const redisGet = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({ userId: USER_ID, provider: 'zotero' }),
      );
    const handleCallback = jest.fn().mockResolvedValue({
      accessToken: 'tok',
      providerUserId: 'gh-1',
    });

    const { service } = createService({
      redis: { get: redisGet, del: jest.fn() },
      github: { handleCallback },
    });

    await expect(
      service.handleCallback({
        provider: 'github',
        codeOrToken: 'code-1',
        state: 'st-mismatch',
        redirectUri: 'http://localhost:18300/cb',
      }),
    ).rejects.toThrow(BadRequestException);

    redisGet.mockResolvedValueOnce(null);
    await expect(
      service.handleCallback({
        provider: 'github',
        codeOrToken: 'code-1',
        redirectUri: 'http://localhost:18300/cb',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.initiateOAuth(
        USER_ID,
        'orcid' as never,
        'http://localhost:18300/cb',
      ),
    ).rejects.toThrow(NotFoundException);
  });
});

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService, RedisCacheService } from '@/core';
import type {
  ExportService,
  ImportService,
} from '@/modules/pages/export-import';
import { GithubPageSyncService } from '@/modules/integrations/github-page-sync.service';
import type { IntegrationsRepository } from '@/modules/integrations/integrations.repository';
import type { GithubProvider } from '@/modules/integrations/providers/github.provider';
import { encryptToken } from '@/modules/integrations/utils/integration-crypto.utils';

describe('GithubPageSyncService', () => {
  const USER_ID = '01920b92-1111-7111-8111-111111111111';
  const PAGE_ID = '01920b92-6666-7666-8666-666666666666';

  function createSyncService(overrides?: {
    repo?: Partial<IntegrationsRepository>;
    githubProvider?: Partial<GithubProvider>;
    exportService?: Partial<ExportService>;
    importService?: Partial<ImportService>;
    redis?: Partial<RedisCacheService>;
    prisma?: Partial<PrismaService>;
  }) {
    const repo = fromPartial<IntegrationsRepository>({
      assertUserPageAccess: jest.fn().mockResolvedValue(undefined),
      requireAuthorizedPage: jest.fn().mockResolvedValue({
        id: PAGE_ID,
        spaceId: '01920b92-4444-7444-8444-444444444444',
      }),
      findActivePageById: jest.fn().mockResolvedValue(null),
      resolveAndAuthorizeSpace: jest.fn().mockResolvedValue({
        spaceId: '01920b92-4444-7444-8444-444444444444',
        isPersonal: false,
      }),
      createPageInSpace: jest.fn().mockResolvedValue({
        id: '01920b92-7777-7777-8777-777777777777',
        spaceId: '01920b92-4444-7444-8444-444444444444',
        title: 'Imported Repository',
      }),
      findConnection: jest.fn().mockResolvedValue(null),
      findGithubLink: jest.fn().mockResolvedValue(null),
      upsertGithubLink: jest.fn(),
      updateGithubLinkLastSynced: jest.fn().mockResolvedValue(undefined),
      ...overrides?.repo,
    });
    const githubProvider = fromPartial<GithubProvider>({
      listRepoFiles: jest.fn(),
      pushProjectTree: jest.fn(),
      ...overrides?.githubProvider,
    });
    const exportService = fromPartial<ExportService>({
      collectProjectEntries: jest.fn().mockResolvedValue([]),
      ...overrides?.exportService,
    });
    const importService = fromPartial<ImportService>({
      hydrateProjectEntries: jest.fn(),
      ...overrides?.importService,
    });
    const redis = overrides?.redis
      ? fromPartial<RedisCacheService>(overrides.redis)
      : undefined;
    const prisma = overrides?.prisma
      ? fromPartial<PrismaService>(overrides.prisma)
      : undefined;

    const service = new GithubPageSyncService(
      repo,
      githubProvider,
      exportService,
      importService,
      redis,
      prisma,
    );

    return { service, repo, githubProvider, exportService };
  }

  it('reports connection and repository link state in getPageGithubLink', async () => {
    const syncedAt = new Date('2026-02-01T12:00:00.000Z');
    const { service } = createSyncService({
      repo: {
        findConnection: jest.fn().mockResolvedValue({
          id: 'conn-1',
          status: 'connected',
          authFailedAt: null,
          accountName: 'flux-research',
        }),
        findGithubLink: jest.fn().mockResolvedValue({
          id: 'link-1',
          repoFullName: 'flux-research/paper-icml',
          branch: 'main',
          lastSyncedAt: syncedAt,
        }),
      },
    });

    const status = await service.getPageGithubLink(USER_ID, PAGE_ID);
    expect(status).toEqual({
      isConnected: true,
      accountName: 'flux-research',
      link: {
        id: 'link-1',
        repoFullName: 'flux-research/paper-icml',
        branch: 'main',
        lastSyncedAt: syncedAt,
      },
    });
  });

  it('serves cached GitHub repository files on cache hit without calling provider API', async () => {
    const cachedPayload = {
      repoFullName: 'flux-research/paper-icml',
      branch: 'main',
      commitSha: 'abc123',
      files: ['main.tex', 'references.bib'],
    };
    const listRepoFiles = jest.fn();

    const { service } = createSyncService({
      repo: {
        findGithubLink: jest.fn().mockResolvedValue({
          id: 'link-1',
          repoFullName: 'flux-research/paper-icml',
          branch: 'main',
        }),
      },
      githubProvider: { listRepoFiles },
      redis: {
        get: jest.fn().mockResolvedValue(cachedPayload),
      },
    });

    const result = await service.listPageGithubFiles(USER_ID, PAGE_ID);
    expect(result).toEqual(cachedPayload);
    expect(listRepoFiles).not.toHaveBeenCalled();
  });

  it('guards linkPageGithub, readPageGithubFile, and pushPageToGithub against missing connections or empty pages', async () => {
    const encrypted = encryptToken('ghp_test_token_123456');
    const { service } = createSyncService({
      repo: {
        findConnection: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue({
            id: 'conn-1',
            status: 'connected',
            authFailedAt: null,
            accessToken: encrypted,
          }),
        findGithubLink: jest.fn().mockResolvedValue(null),
      },
    });

    await expect(
      service.linkPageGithub(USER_ID, {
        pageId: PAGE_ID,
        repoFullName: 'org/repo',
        branch: 'main',
      }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.readPageGithubFile(USER_ID, PAGE_ID, '   '),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.pushPageToGithub(USER_ID, {
        pageId: PAGE_ID,
        commitMessage: 'sync manuscript',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('deletes a newly created page when GitHub hydration fails', async () => {
    const pageDelete = jest.fn().mockResolvedValue(undefined);
    const { service, githubProvider } = createSyncService({
      repo: {
        findConnection: jest.fn().mockResolvedValue({
          id: 'conn-1',
          status: 'connected',
          authFailedAt: null,
          accessToken: encryptToken('ghp_test_token_123456'),
        }),
      },
      githubProvider: {
        pullProjectTree: jest
          .fn()
          .mockResolvedValue([
            { path: 'main.tex', data: Buffer.from('draft') },
          ]),
      },
      importService: {
        hydrateProjectEntries: jest
          .fn()
          .mockRejectedValue(new Error('archive hydration failed')),
      },
      prisma: {
        page: { delete: pageDelete },
      },
    });

    await expect(
      service.importGithubRepo(USER_ID, { repoFullName: 'org/repo' }),
    ).rejects.toThrow('archive hydration failed');

    expect(githubProvider.pullProjectTree).toHaveBeenCalledTimes(1);
    expect(pageDelete).toHaveBeenCalledWith({
      where: { id: '01920b92-7777-7777-8777-777777777777' },
    });
  });
});

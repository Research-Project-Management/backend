import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService, RedisCacheService, isUuid } from '@/core';
import {
  ArchiveEntryVo,
  ExportService,
  ImportService,
  ImportSummaryVo,
} from '@/modules/pages/export-import';
import { IntegrationsRepository } from './integrations.repository';
import { GithubProvider } from './providers/github.provider';
import { decryptToken } from './utils/integration-crypto.utils';
import {
  CreateGithubRepoDto,
  ImportGithubRepoDto,
  LinkGithubRepoDto,
  PullGithubDto,
  PushGithubDto,
} from './dto/github-sync.dto';

const GITHUB_FILES_CACHE_TTL_SECONDS = 45;

@Injectable()
export class GithubPageSyncService {
  constructor(
    private readonly repo: IntegrationsRepository,
    private readonly githubProvider: GithubProvider,
    private readonly exportService: ExportService,
    private readonly importService: ImportService,
    @Optional() private readonly redis?: RedisCacheService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private async rollbackImportedPage(pageId: string): Promise<void> {
    if (!this.prisma?.page?.delete) {
      throw new Error(
        `Cannot roll back imported GitHub page ${pageId}: Prisma is unavailable.`,
      );
    }

    if (this.prisma.$transaction) {
      await this.prisma.$transaction(async (tx) => {
        await tx.page.delete({ where: { id: pageId } });
      });
      return;
    }

    await this.prisma.page.delete({ where: { id: pageId } });
  }

  private filesCacheKey(pageId: string, branch: string): string {
    return `integrations:github:files:${pageId}:${branch}`;
  }

  private async invalidateFilesCache(
    pageId: string,
    branch: string,
  ): Promise<void> {
    if (!this.redis) return;
    await this.redis.del(this.filesCacheKey(pageId, branch));
  }

  private async getDecryptedGithubToken(
    userId: string,
  ): Promise<{ token: string; connId: string }> {
    const conn = await this.repo.findConnection(userId, 'github');
    if (!conn) {
      throw new NotFoundException(
        'GitHub is not connected. Please connect your GitHub account first.',
      );
    }

    if (conn.authFailedAt || conn.status !== 'connected') {
      throw new BadRequestException(
        'GitHub authorization has expired. Please reconnect.',
      );
    }

    const token = decryptToken(conn.accessToken);
    return { token, connId: conn.id };
  }

  async listGithubBranches(
    userId: string,
    repoFullName: string,
  ): Promise<string[]> {
    const { token } = await this.getDecryptedGithubToken(userId);
    return await this.githubProvider.listBranches(token, repoFullName);
  }

  async getGithubBranchCommit(
    userId: string,
    repoFullName: string,
    branch: string,
  ): Promise<string> {
    const { token } = await this.getDecryptedGithubToken(userId);
    return await this.githubProvider.getBranchCommit(
      token,
      repoFullName,
      branch,
    );
  }

  async createGithubRepo(userId: string, dto: CreateGithubRepoDto) {
    const { token } = await this.getDecryptedGithubToken(userId);
    return await this.githubProvider.createRepository(
      token,
      dto.name,
      dto.private ?? true,
      dto.description,
    );
  }

  async linkPageGithub(userId: string, dto: LinkGithubRepoDto) {
    await this.repo.assertUserPageAccess(userId, dto.pageId, 'manage');
    const { connId } = await this.getDecryptedGithubToken(userId);
    const branch = dto.branch || 'main';

    const link = await this.repo.upsertGithubLink({
      pageId: dto.pageId,
      userIntegrationId: connId,
      repoFullName: dto.repoFullName,
      branch,
    });

    return {
      linkId: link.id,
      pageId: link.pageId,
      repoFullName: link.repoFullName,
      branch: link.branch,
      lastSyncedAt: link.lastSyncedAt,
    };
  }

  async getPageGithubLink(userId: string, pageId: string) {
    await this.repo.assertUserPageAccess(userId, pageId, 'read');
    const [conn, link] = await Promise.all([
      this.repo.findConnection(userId, 'github'),
      this.repo.findGithubLink(pageId),
    ]);

    return {
      isConnected: Boolean(
        conn && !conn.authFailedAt && conn.status === 'connected',
      ),
      accountName: conn?.accountName ?? null,
      link: link
        ? {
            id: link.id,
            repoFullName: link.repoFullName,
            branch: link.branch,
            lastSyncedAt: link.lastSyncedAt,
          }
        : null,
    };
  }

  async listPageGithubFiles(userId: string, pageId: string, branch?: string) {
    await this.repo.requireAuthorizedPage(userId, pageId, 'read');
    const link = await this.repo.findGithubLink(pageId);
    if (!link) {
      throw new NotFoundException(
        'This page is not linked to a GitHub repository.',
      );
    }
    const targetBranch = branch?.trim() || link.branch || 'main';
    const cacheKey = this.filesCacheKey(pageId, targetBranch);
    if (this.redis) {
      const cached = await this.redis.get<{
        repoFullName: string;
        branch: string;
        commitSha: string;
        files: string[];
      }>(cacheKey);
      if (cached && cached.repoFullName === link.repoFullName) {
        return cached;
      }
    }

    const { token } = await this.getDecryptedGithubToken(userId);
    const result = await this.githubProvider.listRepoFiles({
      decryptedToken: token,
      repoFullName: link.repoFullName,
      branch: targetBranch,
    });
    const payload = {
      repoFullName: link.repoFullName,
      branch: result.branch,
      commitSha: result.commitSha,
      files: result.files,
    };
    if (this.redis) {
      await this.redis.set(cacheKey, payload, GITHUB_FILES_CACHE_TTL_SECONDS);
    }
    return payload;
  }

  async readPageGithubFile(
    userId: string,
    pageId: string,
    filePath: string,
    ref?: string,
  ) {
    if (!filePath?.trim()) {
      throw new BadRequestException('path query parameter is required');
    }
    await this.repo.requireAuthorizedPage(userId, pageId, 'read');
    const link = await this.repo.findGithubLink(pageId);
    if (!link) {
      throw new NotFoundException(
        'This page is not linked to a GitHub repository.',
      );
    }
    const { token } = await this.getDecryptedGithubToken(userId);
    return await this.githubProvider.readRepoFile({
      decryptedToken: token,
      repoFullName: link.repoFullName,
      path: filePath.trim(),
      ref: ref?.trim() || link.branch || 'main',
    });
  }

  async pushPageToGithub(userId: string, dto: PushGithubDto) {
    const page = await this.repo.requireAuthorizedPage(
      userId,
      dto.pageId,
      'write',
    );
    const { token } = await this.getDecryptedGithubToken(userId);

    const link = await this.repo.findGithubLink(page.id);
    if (!link) {
      throw new BadRequestException(
        'This page is not linked to a GitHub repository. Please link a repository first.',
      );
    }

    const repoFullName = link.repoFullName;
    const branch = dto.branch || link.branch || 'main';

    const entries = await this.exportService.collectProjectEntries(
      page.spaceId,
      false,
      page.id,
    );
    if (entries.length === 0) {
      throw new BadRequestException('Page has no files to commit.');
    }

    const filesToPush = await Promise.all(
      entries.map(async (e) => ({
        path: e.path,
        data: e.data ?? (e.getData ? await e.getData() : Buffer.alloc(0)),
      })),
    );

    const pushResult = await this.githubProvider.pushProjectTree({
      decryptedToken: token,
      repoFullName,
      branch,
      files: filesToPush,
      commitMessage: dto.commitMessage,
    });

    await this.repo.updateGithubLinkLastSynced(link.id);
    await this.invalidateFilesCache(page.id, branch);

    return {
      success: true,
      repoFullName,
      branch,
      commitSha: pushResult.commitSha,
      commitUrl: pushResult.commitUrl,
      fileCount: entries.length,
      syncedAt: new Date(),
    };
  }

  async pullPageFromGithub(userId: string, dto: PullGithubDto) {
    const page = await this.repo.requireAuthorizedPage(
      userId,
      dto.pageId,
      'write',
    );
    const { token } = await this.getDecryptedGithubToken(userId);

    const link = await this.repo.findGithubLink(page.id);
    if (!link) {
      throw new BadRequestException(
        'This page is not linked to a GitHub repository. Please link a repository first.',
      );
    }

    const repoFullName = link.repoFullName;
    const branch = dto.branch || link.branch || 'main';

    const pulledFiles = await this.githubProvider.pullProjectTree({
      decryptedToken: token,
      repoFullName,
      branch,
    });

    if (pulledFiles.length === 0) {
      throw new BadRequestException(
        `No files found in ${repoFullName} on branch ${branch}.`,
      );
    }

    const archiveEntries = pulledFiles.map((file) =>
      ArchiveEntryVo.create(file.path, file.data),
    );

    const summary = await this.importService.hydrateProjectEntries(
      page.spaceId,
      archiveEntries,
      userId,
      { overwrite: true },
      page.id,
    );

    await this.repo.updateGithubLinkLastSynced(link.id);
    await this.invalidateFilesCache(page.id, branch);

    return {
      success: true,
      repoFullName,
      branch,
      filesImported: pulledFiles.length,
      syncedAt: new Date(),
      summary: summary.toJSON(),
    };
  }

  async importGithubRepo(userId: string, dto: ImportGithubRepoDto) {
    const rawPageId = dto.pageId?.trim() || undefined;
    const rawSpaceId = dto.spaceId?.trim() || undefined;
    const defaultTitle =
      dto.title?.trim() ||
      dto.repoFullName.split('/')[1]?.trim() ||
      'Imported Repository';

    let targetSpaceId: string;
    let targetPageId: string | undefined;

    const existingPage =
      rawPageId && isUuid(rawPageId)
        ? await this.repo.findActivePageById(rawPageId)
        : null;

    const treatAsExistingPage =
      Boolean(existingPage) &&
      (!rawSpaceId || existingPage!.id !== existingPage!.spaceId);

    if (treatAsExistingPage && existingPage) {
      const authorizedPage = await this.repo.requireAuthorizedPage(
        userId,
        existingPage.id,
        'write',
      );
      targetSpaceId = authorizedPage.spaceId;
      targetPageId = authorizedPage.id;
    } else {
      const authorizedSpace = await this.repo.resolveAndAuthorizeSpace(
        userId,
        rawSpaceId,
        'write',
      );
      targetSpaceId = authorizedSpace.spaceId;
    }

    const { token, connId } = await this.getDecryptedGithubToken(userId);
    const branch = dto.branch || 'main';

    const pulledResult = await this.githubProvider.pullProjectTree({
      decryptedToken: token,
      repoFullName: dto.repoFullName,
      branch,
    });

    const pulledFiles = Array.isArray(pulledResult) ? pulledResult : [];
    const commitSha = (pulledResult as { commitSha?: string })?.commitSha ?? '';

    if (pulledFiles.length === 0) {
      throw new BadRequestException(
        `No files found in ${dto.repoFullName} on branch ${branch}.`,
      );
    }

    let createdPageId: string | undefined;
    if (!targetPageId) {
      const createdPage = await this.repo.createPageInSpace({
        spaceId: targetSpaceId,
        title: defaultTitle,
        createdById: userId,
      });
      targetPageId = createdPage.id;
      createdPageId = createdPage.id;
    }

    const archiveEntries = pulledFiles.map((file) =>
      ArchiveEntryVo.create(file.path, file.data),
    );

    let summary: ImportSummaryVo;
    try {
      summary = await this.importService.hydrateProjectEntries(
        targetSpaceId,
        archiveEntries,
        userId,
        { overwrite: true, defaultTitle },
        targetPageId,
      );

      const link = await this.repo.upsertGithubLink({
        pageId: targetPageId,
        userIntegrationId: connId,
        repoFullName: dto.repoFullName,
        branch,
      });
      await this.repo.updateGithubLinkLastSynced(link.id);
      await this.invalidateFilesCache(targetPageId, branch);
    } catch (error) {
      if (!createdPageId) throw error;

      try {
        await this.rollbackImportedPage(createdPageId);
      } catch (rollbackError) {
        const rollbackFailure = new Error(
          `GitHub repository import failed and page rollback was incomplete: ${String(rollbackError)}`,
        );
        Object.defineProperty(rollbackFailure, 'cause', {
          value: rollbackError,
          enumerable: false,
        });
        throw rollbackFailure;
      }
      throw error;
    }

    const importedCount = pulledFiles.length;
    const rootDocId = summary.rootDocId || targetPageId;

    return {
      success: true,
      pageId: targetPageId,
      rootDocId,
      rootDocPath: summary.rootDocPath,
      spaceId: targetSpaceId,
      isPersonal: targetSpaceId.toLowerCase() === userId.toLowerCase(),
      importedCount,
      filesImported: importedCount,
      commitSha,
      repoFullName: dto.repoFullName,
      branch,
      title: summary.title || defaultTitle,
      syncedAt: new Date(),
      summary: summary.toJSON(),
    };
  }
}

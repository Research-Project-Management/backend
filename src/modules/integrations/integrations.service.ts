import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  Logger,
} from '@nestjs/common';
import { RedisCacheService, isUuid } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  PageDomainEventBus,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import {
  ArchiveEntryVo,
  ExportService,
  ImportService,
} from '@/modules/pages/export-import';
import { FilestoreService } from '@/modules/pages/filestore';
import { StructureService } from '@/modules/pages/structure';
import { INTEGRATIONS_CACHE_KEYS } from './integrations.cache-keys';
import { UserIntegration } from '@prisma/client';
import { IntegrationsRepository } from './integrations.repository';
import {
  IIntegrationProvider,
  INTEGRATION_PROVIDERS,
  IntegrationProviderType,
  OAuthInitiationResult,
  RemoteCollectionItem,
} from './providers/integration-provider.interface';
import { ZoteroProvider } from './providers/zotero.provider';
import { MendeleyProvider } from './providers/mendeley.provider';
import { GithubProvider } from './providers/github.provider';
import { decryptToken, encryptToken } from './utils/integration-crypto.utils';
import { SyncCollectionDto } from './dto/sync-collection.dto';
import {
  CreateGithubRepoDto,
  LinkGithubRepoDto,
  PushGithubDto,
  PullGithubDto,
  ImportGithubRepoDto,
} from './dto/github-sync.dto';

export interface ProviderStatusSummary {
  provider: IntegrationProviderType;
  name: string;
  description: string;
  category: 'reference' | 'identity' | 'git';
  status: string;
  accountName?: string | null;
  accountEmail?: string | null;
  lastSyncedAt?: Date | null;
  connectedAt?: Date | null;
  needsReconnect: boolean;
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);
  private readonly providers = new Map<
    IntegrationProviderType,
    IIntegrationProvider
  >();
  private readonly inMemoryOAuthState = new Map<
    string,
    { userId: string; provider: string; expiresAt: number }
  >();
  constructor(
    private readonly repo: IntegrationsRepository,
    private readonly zoteroProvider: ZoteroProvider,
    private readonly mendeleyProvider: MendeleyProvider,
    private readonly githubProvider: GithubProvider,
    private readonly filestoreService: FilestoreService,
    private readonly exportService: ExportService,
    private readonly importService: ImportService,
    @Optional() private readonly docstoreService?: DocstoreService,
    @Optional() private readonly structureService?: StructureService,
    @Optional() private readonly redis?: RedisCacheService,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    private readonly liveCollab?: LiveCollaborationPort,
    @Optional()
    private readonly domainEventBus?: PageDomainEventBus,
  ) {
    this.providers.set(this.zoteroProvider.provider, this.zoteroProvider);
    this.providers.set(this.mendeleyProvider.provider, this.mendeleyProvider);
    this.providers.set(this.githubProvider.provider, this.githubProvider);
  }

  private pruneExpiredOAuthStates(): void {
    const now = Date.now();
    for (const [key, entry] of this.inMemoryOAuthState.entries()) {
      if (entry.expiresAt <= now) {
        this.inMemoryOAuthState.delete(key);
      }
    }
    while (this.inMemoryOAuthState.size > 5000) {
      const oldestKey = this.inMemoryOAuthState.keys().next().value;
      if (!oldestKey) break;
      this.inMemoryOAuthState.delete(oldestKey);
    }
  }

  private validateRedirectUri(redirectUri: string): void {
    if (!redirectUri) return;
    let parsed: URL;
    try {
      parsed = new URL(redirectUri);
    } catch {
      throw new BadRequestException('Invalid redirectUri URL format');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException('Invalid redirectUri protocol');
    }

    const allowedOrigins = new Set<string>();
    for (const envUrl of [process.env.CLIENT_URL, process.env.API_URL]) {
      if (envUrl) {
        try {
          allowedOrigins.add(new URL(envUrl).origin);
        } catch {
          // ignore malformed env URL
        }
      }
    }

    if (
      allowedOrigins.size > 0 &&
      !allowedOrigins.has(parsed.origin) &&
      parsed.hostname !== 'localhost' &&
      parsed.hostname !== '127.0.0.1'
    ) {
      throw new BadRequestException(
        `Disallowed redirectUri origin: ${parsed.origin}`,
      );
    }
  }

  private getProvider(provider: IntegrationProviderType): IIntegrationProvider {
    const instance = this.providers.get(provider);
    if (!instance) {
      throw new NotFoundException(
        `Unsupported integration provider: ${provider}`,
      );
    }
    return instance;
  }

  async getStatus(userId: string): Promise<ProviderStatusSummary[]> {
    const connections = await this.repo.findAllUserConnections(userId);
    const connectionMap = new Map(connections.map((c) => [c.provider, c]));

    const metadata: Record<
      IntegrationProviderType,
      {
        name: string;
        description: string;
        category: 'reference' | 'identity' | 'git';
      }
    > = {
      zotero: {
        name: 'Zotero',
        description:
          'Sync collections, references, and PDF metadata from your personal or group library.',
        category: 'reference',
      },
      mendeley: {
        name: 'Mendeley',
        description:
          'Connect your Elsevier Mendeley reference manager library directly to Flux.',
        category: 'reference',
      },
      orcid: {
        name: 'ORCID',
        description:
          'Connect your researcher profile to automatically sync your published works.',
        category: 'identity',
      },
      github: {
        name: 'GitHub',
        description:
          'Two-way sync manuscripts with GitHub repositories, branches, and commits.',
        category: 'git',
      },
    };

    return INTEGRATION_PROVIDERS.map((provider) => {
      const conn = connectionMap.get(provider);
      const meta = metadata[provider];

      if (!conn) {
        return {
          provider,
          name: meta.name,
          description: meta.description,
          category: meta.category,
          status: 'revoked',
          needsReconnect: false,
        };
      }

      const needsReconnect = Boolean(
        conn.authFailedAt || conn.status !== 'connected',
      );

      return {
        provider,
        name: meta.name,
        description: meta.description,
        category: meta.category,
        status: conn.status,
        accountName: conn.accountName,
        accountEmail: conn.accountEmail,
        lastSyncedAt: conn.lastSyncedAt,
        connectedAt: conn.connectedAt,
        needsReconnect,
      };
    });
  }

  async initiateOAuth(
    userId: string,
    provider: IntegrationProviderType,
    redirectUri: string,
  ): Promise<OAuthInitiationResult> {
    this.validateRedirectUri(redirectUri);
    this.pruneExpiredOAuthStates();
    const result = await this.getProvider(provider).initiateOAuth(
      userId,
      redirectUri,
    );
    if (result.state) {
      if (this.redis) {
        await this.redis.set(
          INTEGRATIONS_CACHE_KEYS.oauthState(result.state),
          JSON.stringify({ userId, provider }),
          900,
        );
      }
      this.inMemoryOAuthState.set(result.state, {
        userId,
        provider,
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
    }
    return result;
  }

  async handleCallback(params: {
    userId?: string;
    provider: IntegrationProviderType;
    codeOrToken: string;
    verifier?: string;
    state?: string;
    secret?: string;
    redirectUri: string;
  }): Promise<void> {
    let stateUserId: string | undefined;

    if (params.state) {
      if (this.redis) {
        const storedJson = await this.redis.get<
          string | { userId: string; provider: string }
        >(INTEGRATIONS_CACHE_KEYS.oauthState(params.state));
        if (storedJson) {
          const stored =
            typeof storedJson === 'string'
              ? JSON.parse(storedJson)
              : storedJson;
          if (stored.provider === params.provider) {
            stateUserId = stored.userId;
            await this.redis.del(
              INTEGRATIONS_CACHE_KEYS.oauthState(params.state),
            );
          } else {
            throw new BadRequestException('OAuth state provider mismatch');
          }
        }
      }
      if (!stateUserId) {
        this.pruneExpiredOAuthStates();
        const mem = this.inMemoryOAuthState.get(params.state);
        if (mem && mem.expiresAt > Date.now()) {
          if (mem.provider === params.provider) {
            stateUserId = mem.userId;
            this.inMemoryOAuthState.delete(params.state);
          } else {
            throw new BadRequestException('OAuth state provider mismatch');
          }
        }
      }
    }

    const providerInstance = this.getProvider(params.provider);

    const exchange = await providerInstance.handleCallback({
      codeOrToken: params.codeOrToken,
      verifier: params.verifier,
      state: params.state,
      secret: params.secret,
      redirectUri: params.redirectUri,
    });

    const targetUserId = stateUserId || exchange.userId || params.userId;

    if (!targetUserId || targetUserId === 'anonymous-user') {
      throw new BadRequestException(
        'Unable to identify the authenticated user session for this integration. Please ensure you are logged into Flux and try connecting again.',
      );
    }

    const encryptedAccess = encryptToken(exchange.accessToken);
    const encryptedRefresh = exchange.refreshToken
      ? encryptToken(exchange.refreshToken)
      : null;
    const tokenExpiresAt = exchange.expiresInSeconds
      ? new Date(Date.now() + exchange.expiresInSeconds * 1000)
      : null;

    await this.repo.upsertConnection({
      userId: targetUserId,
      provider: params.provider,
      accessToken: encryptedAccess,
      refreshToken: encryptedRefresh,
      tokenExpiresAt,
      providerUserId: exchange.providerUserId,
      accountName: exchange.accountName,
      accountEmail: exchange.accountEmail,
      metadata: exchange.metadata,
    });
  }

  async disconnect(
    userId: string,
    provider: IntegrationProviderType,
  ): Promise<void> {
    await this.repo.deleteConnection(userId, provider);
  }

  async connectZoteroApiKey(
    userId: string,
    dto: { zoteroUserId: string; apiKey: string },
  ): Promise<{ success: boolean; accountName: string }> {
    const cleanUserId = dto.zoteroUserId.trim();
    const cleanApiKey = dto.apiKey.trim();
    if (!cleanUserId || !cleanApiKey) {
      throw new BadRequestException(
        'Zotero User ID and Personal API Key are required.',
      );
    }

    try {
      const testRes = await fetch(
        `https://api.zotero.org/users/${encodeURIComponent(cleanUserId)}/items/top?limit=1`,
        {
          headers: {
            'Zotero-API-Key': cleanApiKey,
            'Zotero-API-Version': '3',
            'User-Agent': 'FluxResearchPlatform/1.0 (https://flux.study)',
          },
        },
      );

      if (!testRes.ok) {
        if (testRes.status === 403 || testRes.status === 401) {
          throw new BadRequestException(
            'Invalid Zotero User ID or API Key. Please verify your credentials at zotero.org/settings/keys',
          );
        }
        throw new BadRequestException(
          `Zotero API returned status ${testRes.status}: ${testRes.statusText}`,
        );
      }
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException(
        `Failed to connect to Zotero API: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const accountName = `Zotero (${cleanUserId})`;
    const encryptedAccess = encryptToken(cleanApiKey);

    await this.repo.upsertConnection({
      userId,
      provider: 'zotero',
      accessToken: encryptedAccess,
      providerUserId: cleanUserId,
      accountName,
      metadata: { connectedVia: 'api_key' },
    });

    return {
      success: true,
      accountName,
    };
  }

  async getValidAccessToken(
    userId: string,
    conn: UserIntegration,
  ): Promise<string> {
    const provider = conn.provider;
    const providerInstance = this.getProvider(provider);

    const isExpired =
      conn.tokenExpiresAt &&
      conn.tokenExpiresAt.getTime() <= Date.now() + 5 * 60 * 1000;

    if (isExpired && conn.refreshToken && providerInstance.refreshAccessToken) {
      try {
        const decryptedRefresh = decryptToken(conn.refreshToken);
        const exchange =
          await providerInstance.refreshAccessToken(decryptedRefresh);
        const newEncryptedAccess = encryptToken(exchange.accessToken);
        const newEncryptedRefresh = exchange.refreshToken
          ? encryptToken(exchange.refreshToken)
          : conn.refreshToken;
        const newTokenExpiresAt = exchange.expiresInSeconds
          ? new Date(Date.now() + exchange.expiresInSeconds * 1000)
          : null;

        await this.repo.upsertConnection({
          userId,
          provider,
          accessToken: newEncryptedAccess,
          refreshToken: newEncryptedRefresh,
          tokenExpiresAt: newTokenExpiresAt,
          providerUserId: conn.providerUserId,
          accountName: conn.accountName || undefined,
          accountEmail: conn.accountEmail || undefined,
          metadata: (conn.metadata as Record<string, unknown>) || undefined,
        });

        return exchange.accessToken;
      } catch (err: unknown) {
        this.logger.warn(
          `Failed to proactively refresh token for ${provider} (user: ${userId}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return decryptToken(conn.accessToken);
  }

  async executeWithTokenRefresh<T>(
    userId: string,
    conn: UserIntegration,
    operation: (decryptedToken: string) => Promise<T>,
  ): Promise<T> {
    const provider = conn.provider;
    const providerInstance = this.getProvider(provider);
    const token = await this.getValidAccessToken(userId, conn);

    try {
      return await operation(token);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (
        (errMsg.includes('401') ||
          errMsg.includes('unauthorized') ||
          errMsg.includes('Unauthorized')) &&
        conn.refreshToken &&
        providerInstance.refreshAccessToken
      ) {
        try {
          this.logger.log(
            `Received 401 for ${provider}; attempting token refresh retry...`,
          );
          const decryptedRefresh = decryptToken(conn.refreshToken);
          const exchange =
            await providerInstance.refreshAccessToken(decryptedRefresh);
          const newEncryptedAccess = encryptToken(exchange.accessToken);
          const newEncryptedRefresh = exchange.refreshToken
            ? encryptToken(exchange.refreshToken)
            : conn.refreshToken;
          const newTokenExpiresAt = exchange.expiresInSeconds
            ? new Date(Date.now() + exchange.expiresInSeconds * 1000)
            : null;

          await this.repo.upsertConnection({
            userId,
            provider,
            accessToken: newEncryptedAccess,
            refreshToken: newEncryptedRefresh,
            tokenExpiresAt: newTokenExpiresAt,
            providerUserId: conn.providerUserId,
            accountName: conn.accountName || undefined,
            accountEmail: conn.accountEmail || undefined,
            metadata: (conn.metadata as Record<string, unknown>) || undefined,
          });

          return await operation(exchange.accessToken);
        } catch (refreshErr) {
          await this.repo.markAuthFailed(userId, provider);
          throw refreshErr;
        }
      }

      if (errMsg.includes('401') || errMsg.includes('403')) {
        await this.repo.markAuthFailed(userId, provider);
      }
      throw err;
    }
  }

  async listCollections(
    userId: string,
    provider: IntegrationProviderType,
  ): Promise<RemoteCollectionItem[]> {
    const conn = await this.repo.findConnection(userId, provider);
    if (!conn) {
      throw new NotFoundException(
        `No active connection found for provider: ${provider}`,
      );
    }

    if (conn.authFailedAt || conn.status !== 'connected') {
      throw new BadRequestException(
        'Integration authentication is expired or invalid.',
      );
    }

    const providerInstance = this.getProvider(provider);
    return this.executeWithTokenRefresh(userId, conn, (token) =>
      providerInstance.fetchCollections(token, conn.providerUserId),
    );
  }

  private async notifyBibDocMutated(
    spaceId: string,
    docId: string,
    lines: string[],
    version: number,
  ): Promise<void> {
    const policy = {
      mode: 'overwrite',
      reason: 'integration-sync',
    } as const;
    if (this.domainEventBus) {
      await this.domainEventBus.publish({
        type: 'manuscript.document.mutated',
        projectId: spaceId,
        docId,
        lines,
        policy,
        version,
        source: 'integration-sync',
        occurredAt: Date.now(),
      });
    } else {
      await this.liveCollab
        ?.applyExternalText(spaceId, docId, lines.join('\n'), policy)
        .catch(() => false);
    }
  }

  async syncPageCollection(
    userId: string,
    provider: IntegrationProviderType,
    dto: SyncCollectionDto,
  ) {
    const page = await this.repo.requireAuthorizedPage(
      userId,
      dto.pageId,
      'write',
    );
    const conn = await this.repo.findConnection(userId, provider);
    if (!conn) {
      throw new NotFoundException(
        `No active connection found for provider: ${provider}`,
      );
    }

    if (conn.authFailedAt || conn.status !== 'connected') {
      throw new BadRequestException(
        'Integration authentication is expired or invalid.',
      );
    }

    const providerInstance = this.getProvider(provider);
    const bibtexContent = await this.executeWithTokenRefresh(
      userId,
      conn,
      (token) =>
        providerInstance.fetchCollectionBibtex(
          token,
          conn.providerUserId,
          dto.collectionId,
        ),
    );

    const targetBibFile = dto.targetBibFile || 'references.bib';
    if (!/^[\w.-]+\.bib$/.test(targetBibFile) || targetBibFile.includes('..')) {
      throw new BadRequestException(
        'targetBibFile must be a valid .bib filename without path traversal',
      );
    }

    const normalizedBibPath = `/${targetBibFile}`;
    const lines = bibtexContent.split(/\r?\n/);

    if (this.docstoreService && this.structureService) {
      try {
        const existingNode = await this.structureService.getNodeByPath(
          page.spaceId,
          normalizedBibPath,
          page.id,
        );
        if (existingNode && existingNode.docId) {
          await this.liveCollab
            ?.flushDocs(page.spaceId, [existingNode.docId])
            .catch(() => []);
          const currentDoc = await this.docstoreService
            .getDoc(page.spaceId, existingNode.docId)
            .catch(() => null);
          const nextVersion = (currentDoc?.version ?? 0) + 1;
          await this.docstoreService.updateDoc(
            page.spaceId,
            existingNode.docId,
            {
              lines,
              version: nextVersion,
            },
          );
          await this.notifyBibDocMutated(
            page.spaceId,
            existingNode.docId,
            lines,
            nextVersion,
          );
        } else {
          if (existingNode) {
            throw new BadRequestException(
              `Target file "${targetBibFile}" already exists as a non-document node.`,
            );
          }
          const doc = await this.docstoreService.createDoc(page.spaceId, {
            path: normalizedBibPath,
            text: bibtexContent,
            lines,
            pageId: page.id,
          });
          await this.structureService.createNode(
            page.spaceId,
            {
              path: normalizedBibPath,
              name: targetBibFile,
              type: 'DOC',
              docId: doc._id,
              pageId: page.id,
            },
            page.id,
          );
          await this.notifyBibDocMutated(
            page.spaceId,
            doc._id,
            lines,
            doc.version ?? 1,
          );
        }
      } catch (docErr: unknown) {
        const errMsg =
          docErr instanceof Error ? docErr.message : String(docErr);
        this.logger.warn(
          `Could not sync docstore node for ${targetBibFile}: ${errMsg}`,
        );
        throw docErr;
      }
    } else if (
      this.filestoreService &&
      typeof this.filestoreService.uploadFileFromBuffer === 'function'
    ) {
      await this.filestoreService.uploadFileFromBuffer(
        page.spaceId,
        targetBibFile,
        Buffer.from(bibtexContent, 'utf-8'),
        'application/x-bibtex',
        { pageId: page.id },
      );
    }

    const link = await this.repo.upsertReferenceLink({
      pageId: page.id,
      userIntegrationId: conn.id,
      collectionId: dto.collectionId,
      collectionName: dto.collectionName || dto.collectionId,
      targetBibFile,
    });

    await this.repo.updateReferenceLinkLastSynced(link.id);

    return {
      linkId: link.id,
      collectionId: link.collectionId,
      collectionName: link.collectionName,
      targetBibFile: link.targetBibFile,
      syncedAt: new Date(),
      bibtexLength: bibtexContent.length,
    };
  }

  async fetchRemoteCollectionBibtex(
    userId: string,
    provider: IntegrationProviderType,
    collectionId: string,
  ): Promise<{
    provider: IntegrationProviderType;
    collectionId: string;
    bibtex: string;
    syncedAt: Date;
  }> {
    const conn = await this.repo.findConnection(userId, provider);
    if (!conn) {
      throw new NotFoundException(
        `No active connection found for provider: ${provider}`,
      );
    }

    if (conn.authFailedAt || conn.status !== 'connected') {
      throw new BadRequestException(
        'Integration authentication is expired or invalid.',
      );
    }

    const providerInstance = this.getProvider(provider);
    const bibtex = await this.executeWithTokenRefresh(userId, conn, (token) =>
      providerInstance.fetchCollectionBibtex(
        token,
        conn.providerUserId,
        collectionId,
      ),
    );

    return {
      provider,
      collectionId,
      bibtex,
      syncedAt: new Date(),
    };
  }

  // ============================================================================
  // GitHub-Specific Specialized Workflows
  // ============================================================================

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
      isConnected: Boolean(conn && !conn.authFailedAt && conn.status === 'connected'),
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
        rawSpaceId ?? rawPageId ?? 'personal',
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
    const commitSha =
      (pulledResult as { commitSha?: string })?.commitSha ?? '';

    if (pulledFiles.length === 0) {
      throw new BadRequestException(
        `No files found in ${dto.repoFullName} on branch ${branch}.`,
      );
    }

    if (!targetPageId) {
      const createdPage = await this.repo.createPageInSpace({
        spaceId: targetSpaceId,
        title: defaultTitle,
        createdById: userId,
      });
      targetPageId = createdPage.id;
    }

    const archiveEntries = pulledFiles.map((file) =>
      ArchiveEntryVo.create(file.path, file.data),
    );

    const summary = await this.importService.hydrateProjectEntries(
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

  async listPageGithubFiles(userId: string, pageId: string, branch?: string) {
    await this.repo.requireAuthorizedPage(userId, pageId, 'read');
    const link = await this.repo.findGithubLink(pageId);
    if (!link) {
      throw new NotFoundException(
        'This page is not linked to a GitHub repository.',
      );
    }
    const { token } = await this.getDecryptedGithubToken(userId);
    const targetBranch = branch?.trim() || link.branch || 'main';
    const result = await this.githubProvider.listRepoFiles({
      decryptedToken: token,
      repoFullName: link.repoFullName,
      branch: targetBranch,
    });
    return {
      repoFullName: link.repoFullName,
      branch: result.branch,
      commitSha: result.commitSha,
      files: result.files,
    };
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
}

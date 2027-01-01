import { resolvePublicUrl } from '../../core/utils/public-urls';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentUser } from '@/modules/identity/auth/decorators/user.decorator';
import { Public } from '@/modules/identity/auth/decorators/public.decorator';
import { JwtAuthGuard } from '@/modules/identity/auth/guards/auth.guard';
import { BypassEnvelope } from '@/core';
import { ApiEnvelopeResponse } from '@/core';
import {
  CollectionBibtexResponseDto,
  GithubImportResponseDto,
  GithubPageLinkStatusResponseDto,
  GithubPageLinkedResponseDto,
  GithubPullResponseDto,
  GithubPushResponseDto,
  GithubRepoCreatedResponseDto,
  GithubRepoFileContentResponseDto,
  GithubRepoFilesResponseDto,
  IntegrationStatusResponseDto,
  IntegrationSyncResponseDto,
  OAuthInitiationResponseDto,
  RemoteCollectionResponseDto,
  ZoteroConnectResponseDto,
} from './dto/integrations-response.dto';
import { IntegrationsService } from './integrations.service';
import { GithubPageSyncService } from './github-page-sync.service';
import {
  IntegrationProviderType,
  isValidProvider,
} from './providers/integration-provider.interface';
import { InitiateOAuthQueryDto } from './dto/initiate-oauth.dto';
import { SyncCollectionDto } from './dto/sync-collection.dto';
import { ConnectApiKeyDto } from './dto/connect-api-key.dto';
import {
  CreateGithubRepoDto,
  LinkGithubRepoDto,
  PushGithubDto,
  PullGithubDto,
  ImportGithubRepoDto,
} from './dto/github-sync.dto';

function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (m) => {
    switch (m) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return m;
    }
  });
}

@ApiTags('Integrations')
@Controller('api/v1/integrations')
@UseGuards(JwtAuthGuard)
export class IntegrationsController {
  constructor(
    private readonly service: IntegrationsService,
    private readonly githubSync: GithubPageSyncService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private resolveCallbackBaseUrl(req: FastifyRequest): string {
    const configured = (
      this.config?.get<string>('API_URL') ||
      process.env.API_URL ||
      ''
    ).trim();
    if (configured) {
      return configured.replace(/\/$/, '');
    }
    const host = (req.headers.host as string) || req.hostname;
    const proto =
      (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    return `${proto}://${host}`.replace(/\/$/, '');
  }

  @Get('status')
  @ApiOperation({
    summary: 'Get current integration connection statuses for user',
  })
  @ApiEnvelopeResponse(IntegrationStatusResponseDto, { isArray: true })
  async getStatus(@CurrentUser('id') userId: string) {
    return await this.service.getStatus(userId);
  }

  // ============================================================================
  // GitHub Repository Specific Endpoints (Placed before parameterized routes)
  // ============================================================================

  @Get('github/repos')
  @ApiOperation({
    summary: 'List repositories belonging to connected GitHub account',
  })
  @ApiEnvelopeResponse(RemoteCollectionResponseDto, { isArray: true })
  async listGithubRepos(@CurrentUser('id') userId: string) {
    return await this.service.listCollections(userId, 'github');
  }

  @Get('github/branches')
  @ApiOperation({ summary: 'List branches for a GitHub repository' })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      required: ['success', 'data', 'timestamp'],
      properties: {
        success: { type: 'boolean', enum: [true] },
        data: { type: 'array', items: { type: 'string' } },
        timestamp: { type: 'string', format: 'date-time' },
        requestId: { type: 'string' },
      },
    },
  })
  async listGithubBranches(
    @CurrentUser('id') userId: string,
    @Query('repoFullName') repoFullName: string,
  ) {
    if (!repoFullName) {
      throw new BadRequestException('repoFullName query parameter is required');
    }
    return await this.githubSync.listGithubBranches(userId, repoFullName);
  }

  @Get('github/commit')
  @ApiOperation({ summary: 'Resolve the current commit for a GitHub branch' })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      required: ['success', 'data', 'timestamp'],
      properties: {
        success: { type: 'boolean', enum: [true] },
        data: { type: 'string' },
        timestamp: { type: 'string', format: 'date-time' },
        requestId: { type: 'string' },
      },
    },
  })
  async getGithubCommit(
    @CurrentUser('id') userId: string,
    @Query('repoFullName') repoFullName: string,
    @Query('branch') branch: string,
  ) {
    if (!repoFullName || !branch) {
      throw new BadRequestException(
        'repoFullName and branch query parameters are required',
      );
    }
    return await this.githubSync.getGithubBranchCommit(
      userId,
      repoFullName,
      branch,
    );
  }

  @Post('github/repos')
  @ApiOperation({ summary: 'Create a new GitHub repository' })
  @ApiEnvelopeResponse(GithubRepoCreatedResponseDto, {
    status: HttpStatus.CREATED,
  })
  async createGithubRepo(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateGithubRepoDto,
  ) {
    return await this.githubSync.createGithubRepo(userId, dto);
  }

  @Get('github/pages/:pageId')
  @ApiOperation({ summary: 'Get GitHub link status for a page' })
  @ApiEnvelopeResponse(GithubPageLinkStatusResponseDto)
  async getPageGithubLink(
    @CurrentUser('id') userId: string,
    @Param('pageId') pageId: string,
  ) {
    return await this.githubSync.getPageGithubLink(userId, pageId);
  }

  @Get('github/pages/:pageId/files')
  @ApiOperation({
    summary: 'List files in the GitHub repository linked to a page',
  })
  @ApiEnvelopeResponse(GithubRepoFilesResponseDto)
  async listPageGithubFiles(
    @CurrentUser('id') userId: string,
    @Param('pageId') pageId: string,
    @Query('branch') branch?: string,
  ) {
    return await this.githubSync.listPageGithubFiles(userId, pageId, branch);
  }

  @Get('github/pages/:pageId/file')
  @ApiOperation({
    summary: 'Read a file from the GitHub repository linked to a page',
  })
  @ApiEnvelopeResponse(GithubRepoFileContentResponseDto)
  async readPageGithubFile(
    @CurrentUser('id') userId: string,
    @Param('pageId') pageId: string,
    @Query('path') filePath: string,
    @Query('ref') ref?: string,
  ) {
    return await this.githubSync.readPageGithubFile(
      userId,
      pageId,
      filePath,
      ref,
    );
  }

  @Post('github/pages/link')
  @ApiOperation({ summary: 'Link a page to a GitHub repository' })
  @ApiEnvelopeResponse(GithubPageLinkedResponseDto, {
    status: HttpStatus.CREATED,
  })
  async linkPageGithub(
    @CurrentUser('id') userId: string,
    @Body() dto: LinkGithubRepoDto,
  ) {
    return await this.githubSync.linkPageGithub(userId, dto);
  }

  @Post('github/pages/push')
  @ApiOperation({
    summary: 'Push page files to linked GitHub repository',
  })
  @ApiEnvelopeResponse(GithubPushResponseDto, { status: HttpStatus.CREATED })
  async pushPageGithub(
    @CurrentUser('id') userId: string,
    @Body() dto: PushGithubDto,
  ) {
    return await this.githubSync.pushPageToGithub(userId, dto);
  }

  @Post('github/pages/pull')
  @ApiOperation({
    summary: 'Pull latest files from linked GitHub repository into page',
  })
  @ApiEnvelopeResponse(GithubPullResponseDto, { status: HttpStatus.CREATED })
  async pullPageGithub(
    @CurrentUser('id') userId: string,
    @Body() dto: PullGithubDto,
  ) {
    return await this.githubSync.pullPageFromGithub(userId, dto);
  }

  @Post('github/pages/import')
  @ApiOperation({
    summary: 'Import a GitHub repository into the page and establish a link',
  })
  @ApiEnvelopeResponse(GithubImportResponseDto, { status: HttpStatus.CREATED })
  async importGithubRepo(
    @CurrentUser('id') userId: string,
    @Body() dto: ImportGithubRepoDto,
  ) {
    return await this.githubSync.importGithubRepo(userId, dto);
  }

  // ============================================================================
  // Parameterized Provider Endpoints
  // ============================================================================

  @Get(':provider/auth-url')
  @ApiOperation({ summary: 'Generate authorization URL for OAuth popup' })
  @ApiEnvelopeResponse(OAuthInitiationResponseDto)
  async getAuthUrl(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: string,
    @Query() query: InitiateOAuthQueryDto,
    @Req() req: FastifyRequest,
  ) {
    if (!isValidProvider(provider)) {
      throw new BadRequestException(
        `Invalid integration provider: ${provider}`,
      );
    }

    const baseUrl = this.resolveCallbackBaseUrl(req);
    const defaultCallback = `${baseUrl}/api/v1/integrations/${provider}/callback`;
    const redirectUri = query.redirectUri || defaultCallback;

    return await this.service.initiateOAuth(userId, provider, redirectUri);
  }

  @Public()
  @BypassEnvelope()
  @Get(':provider/callback')
  @ApiOperation({
    summary: 'Public OAuth callback endpoint for popup handshake',
  })
  async handleCallback(
    @Param('provider') provider: string,
    @Query() query: Record<string, string>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    if (!isValidProvider(provider)) {
      res
        .type('text/html')
        .send(`<h3>Invalid provider</h3><script>window.close();</script>`);
      return;
    }

    try {
      const codeOrToken = query.oauth_token || query.code || '';
      const verifier = query.oauth_verifier || '';
      const state = query.state || '';

      const baseUrl = this.resolveCallbackBaseUrl(req);
      const redirectUri = `${baseUrl}/api/v1/integrations/${provider}/callback`;

      await this.service.handleCallback({
        provider,
        codeOrToken,
        verifier,
        state,
        redirectUri,
      });

      const clientUrl = resolvePublicUrl(
        'CLIENT_URL',
        this.config?.get<string>('CLIENT_URL') ?? process.env.CLIENT_URL,
      );

      const safeClientUrl = JSON.stringify(clientUrl || '');

      const html = `<!DOCTYPE html>
<html>
<head><title>Authorization Successful</title></head>
<body style="font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #09090b; color: #f4f4f5;">
  <div style="text-align: center;">
    <h2>Connected Successfully</h2>
    <p>Returning to Flux...</p>
  </div>
  <script>
    try {
      const targetOrigin = ${safeClientUrl} || window.location.origin;
      if (window.opener) {
        window.opener.postMessage({ type: 'OAUTH_SUCCESS', provider: '${escapeHtml(provider)}' }, targetOrigin);
      }
      setTimeout(() => {
        window.close();
        setTimeout(() => {
          window.location.href = targetOrigin + '/settings/integrations';
        }, 400);
      }, 400);
    } catch (e) {
      window.close();
    }
  </script>
</body>
</html>`;

      res.type('text/html').send(html);
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error ? err.message : 'Failed to exchange credentials';
      const errorHtml = `<!DOCTYPE html>
<html>
<head><title>Authorization Failed</title></head>
<body style="font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #09090b; color: #ef4444;">
  <div style="text-align: center;">
    <h2>Authorization Error</h2>
    <p>${escapeHtml(errMsg)}</p>
    <button onclick="window.close()" style="margin-top: 1rem; padding: 0.5rem 1rem; cursor: pointer;">Close Window</button>
  </div>
</body>
</html>`;
      res.type('text/html').send(errorHtml);
    }
  }

  @Delete(':provider')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect third-party integration' })
  async disconnect(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: string,
  ) {
    if (!isValidProvider(provider)) {
      throw new BadRequestException(
        `Invalid integration provider: ${provider}`,
      );
    }
    await this.service.disconnect(userId, provider);
  }

  @Get(':provider/collections')
  @ApiOperation({
    summary: 'List collections from connected third-party library',
  })
  @ApiEnvelopeResponse(RemoteCollectionResponseDto, { isArray: true })
  async listCollections(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: string,
  ) {
    if (!isValidProvider(provider)) {
      throw new BadRequestException(
        `Invalid integration provider: ${provider}`,
      );
    }
    return await this.service.listCollections(userId, provider);
  }

  @Post(':provider/sync')
  @ApiOperation({
    summary: 'Sync remote collection to page references.bib file',
  })
  @ApiEnvelopeResponse(IntegrationSyncResponseDto, {
    status: HttpStatus.CREATED,
  })
  async syncPage(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: string,
    @Body() dto: SyncCollectionDto,
  ) {
    if (!isValidProvider(provider)) {
      throw new BadRequestException(
        `Invalid integration provider: ${provider}`,
      );
    }

    return await this.service.syncPageCollection(userId, provider, dto);
  }

  @Post('zotero/api-key')
  @ApiOperation({
    summary: 'Connect Zotero account directly via personal API key',
  })
  @ApiEnvelopeResponse(ZoteroConnectResponseDto, { status: HttpStatus.CREATED })
  async connectZoteroApiKey(
    @CurrentUser('id') userId: string,
    @Body() dto: ConnectApiKeyDto,
  ) {
    return await this.service.connectZoteroApiKey(userId, dto);
  }

  @Get(':provider/collections/:collectionId/bibtex')
  @ApiOperation({
    summary:
      'Fetch BibTeX entries from a connected Zotero/Mendeley collection for Library ingestion',
  })
  @ApiEnvelopeResponse(CollectionBibtexResponseDto)
  async getCollectionBibtex(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: string,
    @Param('collectionId') collectionId: string,
  ) {
    if (!isValidProvider(provider)) {
      throw new BadRequestException(
        `Invalid integration provider: ${provider}`,
      );
    }
    return await this.service.fetchRemoteCollectionBibtex(
      userId,
      provider,
      collectionId,
    );
  }
}

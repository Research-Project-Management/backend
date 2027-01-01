import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { mapWithConcurrency } from '@/core';
import {
  IIntegrationProvider,
  IntegrationProviderType,
  OAuthExchangeResult,
  OAuthInitiationResult,
  RemoteCollectionItem,
} from './integration-provider.interface';

const GITHUB_BLOB_CONCURRENCY = 6;

interface GitHubRepoItem {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  html_url: string;
  description?: string;
  default_branch: string;
  stargazers_count: number;
  owner?: {
    login: string;
    avatar_url?: string;
  };
}

@Injectable()
export class GithubProvider implements IIntegrationProvider {
  readonly provider: IntegrationProviderType = 'github';
  private readonly logger = new Logger(GithubProvider.name);

  private readonly clientId: string;
  private readonly clientSecret: string;

  constructor() {
    this.clientId =
      process.env.GITHUB_INTEGRATION_CLIENT_ID ||
      process.env.GITHUB_CLIENT_ID ||
      '';
    this.clientSecret =
      process.env.GITHUB_INTEGRATION_CLIENT_SECRET ||
      process.env.GITHUB_CLIENT_SECRET ||
      '';
  }

  private validateRepoFullName(repoFullName: string): string {
    const trimmed = (repoFullName || '').trim();
    if (
      !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(trimmed) ||
      trimmed.includes('..')
    ) {
      throw new BadRequestException(
        `Invalid GitHub repository name: ${repoFullName}`,
      );
    }
    const [owner, repo] = trimmed.split('/');
    return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  private encodeGitRef(ref: string): string {
    const trimmed = (ref || 'main').trim();
    if (
      !trimmed ||
      trimmed.includes('..') ||
      /[\x00-\x20~^:?*[\\#]/.test(trimmed) ||
      trimmed.startsWith('/') ||
      trimmed.endsWith('/') ||
      trimmed.endsWith('.lock')
    ) {
      throw new BadRequestException(`Invalid Git branch or reference: ${ref}`);
    }
    return trimmed
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  private isSafeGitTreePath(filePath: string): boolean {
    if (!filePath || typeof filePath !== 'string') return false;
    if (
      filePath.startsWith('/') ||
      filePath.includes('\\') ||
      filePath.includes('\0')
    ) {
      return false;
    }
    const segments = filePath.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || seg.toLowerCase() === '.git') {
        return false;
      }
    }
    return true;
  }

  async initiateOAuth(
    userId: string,
    redirectUri: string,
  ): Promise<OAuthInitiationResult> {
    if (!this.clientId || !this.clientSecret) {
      throw new BadRequestException(
        'GitHub OAuth credentials (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET) are not configured on the server.',
      );
    }

    const state = `state_${userId}_${randomBytes(8).toString('hex')}`;
    const scope = 'repo,read:user,user:email';
    const authUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(
      this.clientId,
    )}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(
      scope,
    )}&state=${encodeURIComponent(state)}`;

    return {
      authUrl,
      state,
    };
  }

  async handleCallback(params: {
    codeOrToken: string;
    verifier?: string;
    state?: string;
    secret?: string;
    redirectUri: string;
  }): Promise<OAuthExchangeResult> {
    if (!this.clientId || !this.clientSecret) {
      throw new BadRequestException(
        'GitHub OAuth credentials are not configured on the server.',
      );
    }

    const tokenRes = await fetch(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'FluxResearchPlatform/1.0',
        },
        body: JSON.stringify({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          code: params.codeOrToken,
          redirect_uri: params.redirectUri,
        }),
      },
    );

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(
        `GitHub token exchange failed: HTTP ${tokenRes.status} ${errText}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      token_type?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (tokenData.error || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description ||
          tokenData.error ||
          'Failed to obtain access token from GitHub',
      );
    }

    const profileRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'FluxResearchPlatform/1.0',
      },
    });

    if (!profileRes.ok) {
      const errText = await profileRes.text();
      throw new Error(
        `Failed to fetch GitHub profile: HTTP ${profileRes.status} ${errText}`,
      );
    }

    const profile = (await profileRes.json()) as {
      id: number;
      login: string;
      name?: string;
      email?: string;
      avatar_url?: string;
      html_url?: string;
    };

    let userEmail = profile.email;
    if (!userEmail) {
      try {
        const emailsRes = await fetch('https://api.github.com/user/emails', {
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`,
            Accept: 'application/vnd.github.v3+json',
            'User-Agent': 'FluxResearchPlatform/1.0',
          },
        });
        if (emailsRes.ok) {
          const emails = (await emailsRes.json()) as Array<{
            email: string;
            primary: boolean;
          }>;
          if (Array.isArray(emails) && emails.length > 0) {
            const primary = emails.find((e) => e.primary);
            userEmail = primary?.email || emails[0]?.email;
          }
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Could not retrieve private email list: ${errMsg}`);
      }
    }

    return {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresInSeconds: tokenData.expires_in,
      providerUserId: String(profile.id),
      accountName: profile.login,
      accountEmail: userEmail || `${profile.login}@users.noreply.github.com`,
      metadata: {
        username: profile.login,
        name: profile.name || profile.login,
        avatarUrl: profile.avatar_url,
        htmlUrl: profile.html_url,
        scope: tokenData.scope,
      },
    };
  }

  async fetchCollections(
    decryptedToken: string,
    _providerUserId: string,
  ): Promise<RemoteCollectionItem[]> {
    const reposRes = await fetch(
      'https://api.github.com/user/repos?per_page=100&sort=updated&type=all',
      {
        headers: {
          Authorization: `Bearer ${decryptedToken}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'FluxResearchPlatform/1.0',
        },
      },
    );

    if (!reposRes.ok) {
      const errText = await reposRes.text();
      throw new Error(
        `Failed to list GitHub repositories: HTTP ${reposRes.status} ${errText}`,
      );
    }

    const repos = (await reposRes.json()) as GitHubRepoItem[];
    if (!Array.isArray(repos)) {
      return [];
    }

    return repos.map((repo) => ({
      id: repo.full_name,
      name: repo.full_name,
      itemCount: repo.stargazers_count ?? 0,
      parentCollectionId: repo.owner?.login || null,
    }));
  }

  async fetchCollectionBibtex(
    decryptedToken: string,
    _providerUserId: string,
    collectionId: string,
  ): Promise<string> {
    const safeRepo = this.validateRepoFullName(collectionId);
    const contentsRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/contents/`,
      {
        headers: {
          Authorization: `Bearer ${decryptedToken}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'FluxResearchPlatform/1.0',
        },
      },
    );

    if (!contentsRes.ok) {
      const errText = await contentsRes.text();
      throw new Error(
        `Failed to fetch repository contents for ${collectionId}: HTTP ${contentsRes.status} ${errText}`,
      );
    }

    const contents = (await contentsRes.json()) as Array<{
      name: string;
      download_url?: string;
      type: string;
    }>;

    if (Array.isArray(contents)) {
      const bibFile = contents.find(
        (c) => c.type === 'file' && c.name.toLowerCase().endsWith('.bib'),
      );
      if (bibFile && bibFile.download_url) {
        const rawRes = await fetch(bibFile.download_url, {
          headers: {
            Authorization: `Bearer ${decryptedToken}`,
            'User-Agent': 'FluxResearchPlatform/1.0',
          },
        });
        if (!rawRes.ok) {
          throw new Error(
            `Failed to download .bib file from ${collectionId}: HTTP ${rawRes.status}`,
          );
        }
        return await rawRes.text();
      }
    }

    throw new BadRequestException(
      `No .bib file found in GitHub repository ${collectionId}`,
    );
  }

  async listBranches(
    decryptedToken: string,
    repoFullName: string,
  ): Promise<string[]> {
    const safeRepo = this.validateRepoFullName(repoFullName);

    const branchesRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/branches?per_page=100`,
      {
        headers: {
          Authorization: `Bearer ${decryptedToken}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'FluxResearchPlatform/1.0',
        },
      },
    );

    if (!branchesRes.ok) {
      const errText = await branchesRes.text();
      throw new Error(
        `Failed to list branches for ${repoFullName}: HTTP ${branchesRes.status} ${errText}`,
      );
    }

    const branches = (await branchesRes.json()) as Array<{ name: string }>;
    return branches.map((b) => b.name);
  }

  async getBranchCommit(
    decryptedToken: string,
    repoFullName: string,
    branch: string,
  ): Promise<string> {
    const safeRepo = this.validateRepoFullName(repoFullName);
    const ref = encodeURIComponent(branch.trim());
    const commitRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/commits/${ref}`,
      {
        headers: {
          Authorization: `Bearer ${decryptedToken}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'FluxResearchPlatform/1.0',
        },
      },
    );
    if (!commitRes.ok) {
      const errText = await commitRes.text();
      throw new Error(
        `Failed to resolve commit for ${repoFullName}@${branch}: HTTP ${commitRes.status} ${errText}`,
      );
    }
    const commit = (await commitRes.json()) as { sha?: string };
    if (!commit.sha) {
      throw new Error(
        `GitHub returned no commit SHA for ${repoFullName}@${branch}`,
      );
    }
    return commit.sha;
  }

  async createRepository(
    decryptedToken: string,
    name: string,
    isPrivate = true,
    description?: string,
  ): Promise<{ fullName: string; htmlUrl: string; defaultBranch: string }> {
    const res = await fetch('https://api.github.com/user/repos', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${decryptedToken}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
        'User-Agent': 'FluxResearchPlatform/1.0',
      },
      body: JSON.stringify({
        name,
        private: isPrivate,
        description: description || 'Created from Flux Pages',
        auto_init: true,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(
        `Failed to create GitHub repository ${name}: HTTP ${res.status} ${errText}`,
      );
    }

    const data = (await res.json()) as GitHubRepoItem;
    return {
      fullName: data.full_name,
      htmlUrl: data.html_url,
      defaultBranch: data.default_branch || 'main',
    };
  }

  async pushProjectTree(params: {
    decryptedToken: string;
    repoFullName: string;
    branch?: string;
    files: Array<{ path: string; data: Buffer }>;
    commitMessage?: string;
    author?: { name: string; email: string };
  }): Promise<{ commitSha: string; commitUrl: string }> {
    const { decryptedToken, repoFullName, files } = params;
    const safeRepo = this.validateRepoFullName(repoFullName);
    const branch = params.branch || 'main';
    const encodedBranch = this.encodeGitRef(branch);
    const commitMessage =
      params.commitMessage || 'Update page from Flux LaTeX Platform';

    const headers = {
      Authorization: `Bearer ${decryptedToken}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'FluxResearchPlatform/1.0',
    };

    const refRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/ref/heads/${encodedBranch}`,
      { headers },
    );

    let latestCommitSha: string;
    if (refRes.ok) {
      const refData = (await refRes.json()) as { object: { sha: string } };
      latestCommitSha = refData.object.sha;
    } else {
      const repoRes = await fetch(`https://api.github.com/repos/${safeRepo}`, {
        headers,
      });
      if (!repoRes.ok) {
        throw new Error(
          `Failed to inspect repository ${repoFullName}: HTTP ${repoRes.status}`,
        );
      }
      const repoData = (await repoRes.json()) as { default_branch: string };
      const defaultBranch = repoData.default_branch || 'main';
      const encodedDefaultBranch = this.encodeGitRef(defaultBranch);

      const defaultRefRes = await fetch(
        `https://api.github.com/repos/${safeRepo}/git/ref/heads/${encodedDefaultBranch}`,
        { headers },
      );
      if (!defaultRefRes.ok) {
        throw new Error(
          `Cannot determine base commit for ${repoFullName}. Ensure the repository is initialized with at least one commit.`,
        );
      }
      const defaultRefData = (await defaultRefRes.json()) as {
        object: { sha: string };
      };
      latestCommitSha = defaultRefData.object.sha;

      if (branch !== defaultBranch) {
        const createRefRes = await fetch(
          `https://api.github.com/repos/${safeRepo}/git/refs`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              ref: `refs/heads/${branch}`,
              sha: latestCommitSha,
            }),
          },
        );
        if (!createRefRes.ok) {
          const errText = await createRefRes.text();
          throw new Error(
            `Failed to create branch ${branch}: HTTP ${createRefRes.status} ${errText}`,
          );
        }
      }
    }

    const uniqueFilesByPath = new Map<string, Buffer>();
    for (const file of files) {
      const cleanPath = file.path.replace(/^\/+/, '');
      if (
        !cleanPath ||
        cleanPath.startsWith('.git/') ||
        !this.isSafeGitTreePath(cleanPath)
      ) {
        continue;
      }
      uniqueFilesByPath.set(cleanPath, file.data);
    }

    const validFiles = Array.from(uniqueFilesByPath.entries()).map(
      ([cleanPath, data]) => ({ cleanPath, data }),
    );

    const treeEntries = await mapWithConcurrency(
      validFiles,
      GITHUB_BLOB_CONCURRENCY,
      async ({ cleanPath, data }) => {
        const base64Content = data.toString('base64');
        const blobRes = await fetch(
          `https://api.github.com/repos/${safeRepo}/git/blobs`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              content: base64Content,
              encoding: 'base64',
            }),
          },
        );

        if (!blobRes.ok) {
          const errText = await blobRes.text();
          throw new Error(
            `Failed to upload blob for ${cleanPath}: HTTP ${blobRes.status} ${errText}`,
          );
        }

        const blobData = (await blobRes.json()) as { sha: string };
        return {
          path: cleanPath,
          mode: '100644' as const,
          type: 'blob' as const,
          sha: blobData.sha,
        };
      },
    );

    const treeRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/trees`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tree: treeEntries,
        }),
      },
    );

    if (!treeRes.ok) {
      const errText = await treeRes.text();
      throw new Error(
        `Failed to create Git tree for ${repoFullName}: HTTP ${treeRes.status} ${errText}`,
      );
    }
    const newTreeData = (await treeRes.json()) as { sha: string };

    const commitPayload: Record<string, unknown> = {
      message: commitMessage,
      tree: newTreeData.sha,
      parents: [latestCommitSha],
    };
    if (params.author) {
      commitPayload.author = {
        name: params.author.name,
        email: params.author.email,
        date: new Date().toISOString(),
      };
    }

    const newCommitRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/commits`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(commitPayload),
      },
    );

    if (!newCommitRes.ok) {
      const errText = await newCommitRes.text();
      throw new Error(
        `Failed to create Git commit: HTTP ${newCommitRes.status} ${errText}`,
      );
    }
    const newCommit = (await newCommitRes.json()) as {
      sha: string;
      html_url?: string;
    };

    const updateRefRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/refs/heads/${encodedBranch}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          sha: newCommit.sha,
          force: false,
        }),
      },
    );

    if (!updateRefRes.ok) {
      const errText = await updateRefRes.text();
      throw new Error(
        `Failed to advance branch ${branch} to ${newCommit.sha}: HTTP ${updateRefRes.status} ${errText}`,
      );
    }

    return {
      commitSha: newCommit.sha,
      commitUrl:
        newCommit.html_url ||
        `https://github.com/${safeRepo}/commit/${newCommit.sha}`,
    };
  }

  async pullProjectTree(params: {
    decryptedToken: string;
    repoFullName: string;
    branch?: string;
  }): Promise<Array<{ path: string; data: Buffer }> & { commitSha?: string }> {
    const { decryptedToken, repoFullName } = params;
    const safeRepo = this.validateRepoFullName(repoFullName);
    const branch = params.branch || 'main';
    const encodedBranch = this.encodeGitRef(branch);

    const headers = {
      Authorization: `Bearer ${decryptedToken}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'FluxResearchPlatform/1.0',
    };

    const refRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/ref/heads/${encodedBranch}`,
      { headers },
    );
    if (!refRes.ok) {
      throw new Error(
        `Failed to find branch ${branch} on ${repoFullName}: HTTP ${refRes.status}`,
      );
    }
    const refData = (await refRes.json()) as { object: { sha: string } };
    const latestCommitSha = refData.object.sha;

    const commitRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/commits/${latestCommitSha}`,
      { headers },
    );
    if (!commitRes.ok) {
      throw new Error(
        `Failed to inspect commit ${latestCommitSha}: HTTP ${commitRes.status}`,
      );
    }
    const commitData = (await commitRes.json()) as { tree: { sha: string } };

    const treeRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/trees/${commitData.tree.sha}?recursive=1`,
      { headers },
    );
    if (!treeRes.ok) {
      throw new Error(`Failed to fetch tree hierarchy: HTTP ${treeRes.status}`);
    }
    const treeData = (await treeRes.json()) as {
      tree: Array<{ path: string; type: string; sha: string; size?: number }>;
    };

    const blobEntries = (treeData.tree || []).filter(
      (item) =>
        item.type === 'blob' &&
        !item.path.startsWith('.git/') &&
        this.isSafeGitTreePath(item.path),
    );

    const downloaded = await mapWithConcurrency(
      blobEntries,
      GITHUB_BLOB_CONCURRENCY,
      async (item): Promise<{ path: string; data: Buffer } | null> => {
        try {
          const blobRes = await fetch(
            `https://api.github.com/repos/${safeRepo}/git/blobs/${item.sha}`,
            { headers },
          );
          if (!blobRes.ok) return null;

          const blobJson = (await blobRes.json()) as {
            content: string;
            encoding: string;
          };

          const buffer =
            blobJson.encoding === 'base64'
              ? Buffer.from(blobJson.content, 'base64')
              : Buffer.from(blobJson.content, 'utf8');

          return {
            path: item.path,
            data: buffer,
          };
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Could not pull blob ${item.path}: ${errMsg}`);
          return null;
        }
      },
    );

    const pulledFiles = downloaded.filter(
      (f): f is { path: string; data: Buffer } => f !== null,
    );

    return Object.assign(pulledFiles, { commitSha: latestCommitSha });
  }

  async listRepoFiles(params: {
    decryptedToken: string;
    repoFullName: string;
    branch?: string;
  }): Promise<{ commitSha: string; branch: string; files: string[] }> {
    const { decryptedToken, repoFullName } = params;
    const safeRepo = this.validateRepoFullName(repoFullName);
    const branch = params.branch || 'main';
    const encodedBranch = this.encodeGitRef(branch);

    const headers = {
      Authorization: `Bearer ${decryptedToken}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'FluxResearchPlatform/1.0',
    };

    const treeRes = await fetch(
      `https://api.github.com/repos/${safeRepo}/git/trees/${encodedBranch}?recursive=1`,
      { headers },
    );
    if (!treeRes.ok) {
      throw new Error(
        `Failed to list files on ${repoFullName}@${branch}: HTTP ${treeRes.status}`,
      );
    }
    const treeData = (await treeRes.json()) as {
      sha?: string;
      tree: Array<{ path: string; type: string }>;
    };
    const commitSha = treeData.sha || branch;

    const files = (treeData.tree || [])
      .filter(
        (item) =>
          item.type === 'blob' &&
          !item.path.startsWith('.git/') &&
          this.isSafeGitTreePath(item.path),
      )
      .map((item) => item.path)
      .slice(0, 500);

    return { commitSha, branch, files };
  }

  async readRepoFile(params: {
    decryptedToken: string;
    repoFullName: string;
    path: string;
    ref?: string;
  }): Promise<{
    repoFullName: string;
    branch: string;
    commitSha: string;
    path: string;
    content: string;
    url: string;
  }> {
    const { decryptedToken, repoFullName } = params;
    const safeRepo = this.validateRepoFullName(repoFullName);
    const cleanPath = params.path.trim().replace(/^\/+/, '');
    if (!cleanPath || !this.isSafeGitTreePath(cleanPath)) {
      throw new Error(`Invalid repository file path: ${params.path}`);
    }
    const branch = params.ref?.trim() || 'main';
    const encodedBranch = this.encodeGitRef(branch);
    const encodedPath = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const headers = {
      Authorization: `Bearer ${decryptedToken}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'FluxResearchPlatform/1.0',
    };

    const [contentRes, refRes] = await Promise.all([
      fetch(
        `https://api.github.com/repos/${safeRepo}/contents/${encodedPath}?ref=${encodedBranch}`,
        { headers },
      ),
      fetch(
        `https://api.github.com/repos/${safeRepo}/git/ref/heads/${encodedBranch}`,
        { headers },
      ),
    ]);
    if (!contentRes.ok) {
      throw new Error(
        `Failed to read '${cleanPath}' from ${repoFullName}@${branch}: HTTP ${contentRes.status}`,
      );
    }
    const payload = (await contentRes.json()) as {
      type?: string;
      content?: string;
      encoding?: string;
      sha?: string;
      html_url?: string;
    };
    if (payload.type !== 'file' || typeof payload.content !== 'string') {
      throw new Error(`Path '${cleanPath}' is not a readable text file`);
    }

    const content =
      payload.encoding === 'base64'
        ? Buffer.from(payload.content.replace(/\n/g, ''), 'base64').toString(
            'utf8',
          )
        : payload.content;

    let commitSha = payload.sha || branch;
    if (refRes.ok) {
      const refData = (await refRes.json()) as { object?: { sha?: string } };
      if (refData.object?.sha) {
        commitSha = refData.object.sha;
      }
    }

    return {
      repoFullName: safeRepo,
      branch,
      commitSha,
      path: cleanPath,
      content,
      url:
        payload.html_url ||
        `https://github.com/${safeRepo}/blob/${branch}/${cleanPath}`,
    };
  }
}

/**
 * modules/pages/clsi/adapters/clsi-runtime.adapter.ts
 * Unified execution seam for Local vs Remote CLSI routing.
 */

import { Injectable } from '@nestjs/common';
import { AuxFileInfo, ReverseSyncPoint, SyncPoint } from '../domain/ports';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { CompilePageDto } from '../dto/compile.dto';
import { ForwardSyncDto, ReverseSyncDto } from '../dto/synctex.dto';
import { ClsiRepository } from '../clsi.repository';
import {
  CompilePipelineResult,
  CompileService,
  enrichUnreachableRemoteFailure,
} from '../services/compile.service';
import { ClsiHealthCheck, type ClsiHealthReport } from './health.adapter';
import { RemoteClsiClientAdapter } from './remote-clsi.adapter';

export interface ClsiRuntimeCompileParams {
  spaceId: string;
  targetPageId?: string;
  scratchWorkspaceId: string;
  mainFile: string;
  target?: CompileTargetKey;
  source: string;
  mergedFiles: Record<string, string | Buffer>;
  fileHashes?: Record<string, string>;
  dto: CompilePageDto;
  engine?: string;
  texLiveVersion: string;
  effectiveTimeoutMs: number;
  cacheKey: string;
  signal: AbortSignal;
  onLogChunk: (chunk: string) => void;
}

export type ClsiHealthReportWithRemote = ClsiHealthReport & {
  remote?: {
    url: string | null;
    reachable: boolean;
  };
};

@Injectable()
export class ClsiRuntimeAdapter {
  constructor(
    private readonly workspace: ClsiRepository,
    private readonly pipeline: CompileService,
    private readonly healthCheck: ClsiHealthCheck,
    private readonly remoteClient: RemoteClsiClientAdapter,
  ) {}

  public isRemoteEnabled(): boolean {
    return this.remoteClient.isEnabled();
  }

  public async compile(
    params: ClsiRuntimeCompileParams,
  ): Promise<CompilePipelineResult> {
    const {
      spaceId,
      targetPageId,
      scratchWorkspaceId,
      mainFile,
      target,
      source,
      mergedFiles,
      fileHashes,
      dto,
      engine,
      texLiveVersion,
      effectiveTimeoutMs,
      cacheKey,
      signal,
      onLogChunk,
    } = params;

    const resolvedTarget =
      target ??
      CompileTargetKey.from({ mainFile, engine, draft: dto.draft });

    const remoteResult = await this.remoteClient.tryRemoteClsiCompile({
      spaceId,
      pageId: targetPageId ?? scratchWorkspaceId,
      mainFile,
      source,
      mergedFiles,
      dto,
      engine,
      effectiveTimeoutMs,
      cacheKey,
      signal,
    });

    if (remoteResult) {
      await this.workspace.writeCachedArtifacts(
        scratchWorkspaceId,
        remoteResult,
        resolvedTarget,
        signal,
      );
      return remoteResult;
    }

    if (
      this.remoteClient.isEnabled() &&
      process.env.NODE_ENV === 'production'
    ) {
      return enrichUnreachableRemoteFailure({
        pipelineResult: {
          success: false,
          status: 'failure',
          error:
            'Remote CLSI service is unreachable; local fallback is disabled in production.',
          pdf: '',
          logs: 'Remote CLSI service is unreachable; local fallback is disabled in production.',
          diagnostics: [],
          durationMs: 0,
        },
        mainFile,
        remoteUrl: this.remoteClient.getBaseUrl(),
      });
    }

    const localResult = await this.pipeline.execute({
      spaceId: scratchWorkspaceId,
      mainFile,
      engine,
      texLiveVersion,
      draft: dto.draft,
      syntaxOnly: dto.syntaxOnly,
      stopOnFirstError: dto.stopOnFirstError ?? false,
      timeoutMs: effectiveTimeoutMs,
      source,
      files: mergedFiles,
      fileHashes,
      signal,
      onLogChunk,
    });

    if (this.remoteClient.isEnabled()) {
      return enrichUnreachableRemoteFailure({
        pipelineResult: localResult,
        mainFile,
        remoteUrl: this.remoteClient.getBaseUrl(),
      });
    }

    return localResult;
  }

  public async cancelCompile(
    scratchId: string,
    mainFile?: string,
  ): Promise<boolean> {
    if (!this.remoteClient.isEnabled()) return false;
    return this.remoteClient
      .tryRemoteCancelCompile(scratchId, mainFile)
      .catch(() => false);
  }

  public async tryRemoteForwardSync(
    dto: ForwardSyncDto,
    scope: { spaceId: string; pageId?: string },
  ): Promise<{ success: boolean; result?: SyncPoint; error?: string } | null> {
    return this.remoteClient.tryRemoteForwardSync(dto, scope);
  }

  public async tryRemoteReverseSync(
    dto: ReverseSyncDto,
    scope: { spaceId: string; pageId?: string },
  ): Promise<{
    success: boolean;
    result?: ReverseSyncPoint;
    error?: string;
  } | null> {
    return this.remoteClient.tryRemoteReverseSync(dto, scope);
  }

  public async listAuxFiles(scratchId: string): Promise<AuxFileInfo[]> {
    let files = await this.workspace.listAuxFiles(scratchId);
    if (files.length === 0 && this.remoteClient.isEnabled()) {
      files = (await this.remoteClient.tryRemoteListAuxFiles(scratchId)) ?? [];
    }
    return files;
  }

  public async readAuxFile(
    scratchId: string,
    filename: string,
    allowRemoteFallback = false,
  ): Promise<Buffer | null> {
    let buffer = await this.workspace.readAuxFile(scratchId, filename);
    if (!buffer && allowRemoteFallback && this.remoteClient.isEnabled()) {
      buffer = await this.remoteClient.tryRemoteDownloadArtifact(
        scratchId,
        filename,
      );
    }
    return buffer;
  }

  public async cleanScratch(
    scratchId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await Promise.all([
      this.pipeline.runWithWorkspaceLock(
        scratchId,
        () => this.workspace.cleanScratch(scratchId),
        signal,
      ),
      this.remoteClient.isEnabled()
        ? this.remoteClient.tryRemoteCleanScratch(scratchId).catch(() => false)
        : Promise.resolve(false),
    ]);
  }

  public async getHealthReport(): Promise<ClsiHealthReportWithRemote> {
    if (this.remoteClient.isEnabled()) {
      const remoteHealth = await this.remoteClient.tryRemoteHealthCheck();
      if (remoteHealth !== null) {
        return {
          ...remoteHealth,
          remote: {
            url: this.remoteClient.getBaseUrl(),
            reachable: true,
          },
        };
      }
      const localReport = await this.healthCheck.checkHealth();
      return {
        ...localReport,
        remote: {
          url: this.remoteClient.getBaseUrl(),
          reachable: false,
        },
      };
    }
    return this.healthCheck.checkHealth();
  }
}

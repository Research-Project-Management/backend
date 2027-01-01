/**
 * modules/pages/clsi/clsi.service.ts
 * Deep module orchestrating CLSI compile operations, multi-target isolation,
 * caching, SyncTeX coordinate resolution, and academic word counts.
 */

import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { FastifyReply } from 'fastify';
import * as crypto from 'crypto';
import { RedisCacheService } from '@/core';
import {
  PAGES_CACHE_KEYS,
  WorkspaceCollectorService,
} from '@/modules/pages/core';
import { SnapshotService } from '@/modules/pages/history';
import { CompilePageDto, ClsiWordCountDto } from './dto/compile.dto';
import { ForwardSyncDto, ReverseSyncDto } from './dto/synctex.dto';
import { WordCountStats } from './domain/ports';
import { CompileTargetKey } from './domain/compile-target.vo';
import {
  DiskUsageCleaner,
  DiskUsageOptions,
} from './adapters/scratch-disk.adapter';
import {
  PlannedFileSet,
  validatePlannedFileSet,
} from './domain/file-set.planner';
import {
  resolveCompileTimeout,
  resolveCompileTimeoutLimits,
} from './domain/compile.policy';
import { CompilePipelineResult } from './services/compile.service';
import { CompileLockService } from './services/compile-lock.service';
import { ClsiMetrics } from './adapters/metrics.adapter';
import { ClsiRuntimeAdapter } from './adapters/clsi-runtime.adapter';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { CompileSourceService } from './services/compile-source.service';
import { SynctexService } from './services/synctex.service';
import { WordCountService } from './services/wordcount.service';
import {
  type EditorLastBuildSummary,
  OutputService,
} from './services/output.service';
import {
  type EnrichedCompileProgressPayload,
  broadcastPostCompileProgress,
  flushPreCompileWorkspace,
  resolveWorkspaceScratchCoordinates,
  tryResolveCachedCompileResult,
} from './services/clsi-orchestrator.helper';

export type ClsiCompileResult = CompilePipelineResult;
export type { EditorLastBuildSummary, EnrichedCompileProgressPayload };

@Injectable()
export class ClsiService implements OnModuleDestroy {
  private readonly logger = new Logger(ClsiService.name);
  private readonly inFlightCompiles = new Map<
    string,
    Promise<ClsiCompileResult>
  >();

  constructor(
    private readonly runtime: ClsiRuntimeAdapter,
    private readonly compileSource: CompileSourceService,
    private readonly diskUsageCleaner: DiskUsageCleaner,
    private readonly compileLock: CompileLockService,
    private readonly metrics: ClsiMetrics,
    private readonly synctexService: SynctexService,
    private readonly wordCountService: WordCountService,
    private readonly outputService: OutputService,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly realtimeService?: RealtimeFacade,
    @Optional() private readonly snapshotService?: SnapshotService,
    @Optional() private readonly workspaceCollector?: WorkspaceCollectorService,
  ) {}

  public onModuleDestroy(): void {
    this.inFlightCompiles.clear();
  }

  @OnEvent('pages.page.deleted', { async: true })
  public async handlePagePurged(payload?: {
    pageId?: string;
    spaceId?: string;
  }): Promise<void> {
    const targetId = payload?.pageId || payload?.spaceId;
    if (!targetId) return;
    await this.cleanScratch(targetId, payload?.pageId).catch((err) => {
      this.logger.warn(
        `Failed to clean CLSI scratch for purged page ${targetId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  private hashSource(source: string): string {
    return crypto
      .createHash('sha256')
      .update(source || '')
      .digest('hex');
  }

  public async compile(
    dto: CompilePageDto,
    userId?: string,
    authorizedSpaceId?: string,
    externalSignal?: AbortSignal,
  ): Promise<ClsiCompileResult> {
    const requestedEngine = dto.engine;
    const texLiveVersion = dto.texLiveVersion || '2025';
    const { spaceId: resolvedSpaceId, pageId: targetPageId } =
      await this.compileSource.resolvePageCompileContext(
        dto,
        authorizedSpaceId,
      );
    const effectiveSpaceId =
      resolvedSpaceId && resolvedSpaceId !== 'default'
        ? resolvedSpaceId
        : userId
          ? `adhoc-${userId}`
          : `adhoc-${crypto.randomUUID()}`;
    const scratchWorkspaceId = targetPageId || effectiveSpaceId;
    const initialTarget = CompileTargetKey.from({
      mainFile: dto.mainFile,
      engine: requestedEngine,
      draft: dto.draft,
    });
    const compileGroup = initialTarget.compileGroupKey(scratchWorkspaceId);
    let activeMainFile = initialTarget.mainFile;

    const effectiveTimeoutMs = resolveCompileTimeout(
      {
        requestedMs: dto.timeoutMs,
        priority: dto.priority,
        draft: dto.draft,
        syntaxOnly: dto.syntaxOnly,
      },
      resolveCompileTimeoutLimits(process.env),
    );
    const metricEngine = requestedEngine || 'pdflatex';

    return await this.compileLock.runWithLock(
      compileGroup,
      userId,
      async (signal, onLogChunk) => {
        await flushPreCompileWorkspace({
          effectiveSpaceId,
          targetPageId,
          dtoPageId: dto.pageId,
          compileSource: this.compileSource,
          workspaceCollector: this.workspaceCollector,
          realtimeService: this.realtimeService,
          logger: this.logger,
        });

        const plan = await this.compileSource.planFiles(
          effectiveSpaceId.startsWith('adhoc-') ? 'default' : effectiveSpaceId,
          dto,
          targetPageId,
        );
        activeMainFile = plan.mainFile;
        const target = CompileTargetKey.from({
          mainFile: plan.mainFile,
          engine: requestedEngine,
          draft: dto.draft,
        });

        if (!effectiveSpaceId.startsWith('adhoc-') || plan.files.size > 0) {
          const validationIssues = validatePlannedFileSet(plan);
          if (validationIssues.length > 0) {
            return {
              success: false,
              status: 'failure',
              outcome: 'validation-problems',
              error: validationIssues[0].message,
              logs: '',
              diagnostics: [],
              validationIssues,
              durationMs: 0,
            };
          }
        }

        const cacheKey = PAGES_CACHE_KEYS.clsiCompile(
          this.hashSource(
            target.cacheIdentity({
              spaceId: effectiveSpaceId,
              scratchWorkspaceId,
              fingerprint: plan.fingerprint,
              texLiveVersion,
              syntaxOnly: dto.syntaxOnly,
              stopOnFirstError: dto.stopOnFirstError,
            }),
          ),
        );
        const cacheable = Boolean(
          dto.useCache && !dto.forceClean && plan.hasMainContent,
        );

        if (cacheable && this.cache) {
          const hit = await tryResolveCachedCompileResult({
            cache: this.cache,
            cacheKey,
            scratchWorkspaceId,
            effectiveSpaceId,
            targetPageId,
            responseMode: dto.responseMode,
            metricEngine,
            target,
            signal,
            outputService: this.outputService,
            metrics: this.metrics,
            logger: this.logger,
          });
          if (hit) return hit;
        }

        if (cacheable) {
          const existingInFlight = this.inFlightCompiles.get(cacheKey);
          if (existingInFlight) {
            const coalesced = await existingInFlight;
            return await this.outputService.formatCompileResultForClient({
              result: coalesced,
              responseMode: dto.responseMode,
              spaceId: effectiveSpaceId,
              pageId: targetPageId,
              scratchWorkspaceId,
              target,
            });
          }
        }

        const compilePromise = this.runScheduledCompile({
          spaceId: effectiveSpaceId,
          plan,
          target,
          dto,
          engine: requestedEngine,
          cacheKey,
          effectiveTimeoutMs,
          metricEngine,
          texLiveVersion,
          signal,
          onLogChunk,
          userId,
          scratchWorkspaceId,
          targetPageId,
        });

        if (cacheable) {
          this.inFlightCompiles.set(cacheKey, compilePromise);
          try {
            return await compilePromise;
          } finally {
            if (this.inFlightCompiles.get(cacheKey) === compilePromise) {
              this.inFlightCompiles.delete(cacheKey);
            }
          }
        }

        return await compilePromise;
      },
      {
        priority: dto.priority ?? 'manual',
        ...(dto.forceClean ? { forceClean: true } : {}),
        ...(externalSignal ? { externalSignal } : {}),
        ...(this.realtimeService && !effectiveSpaceId.startsWith('adhoc-')
          ? {
              onLogFlush: (logs: string[]) => {
                const progress: EnrichedCompileProgressPayload = {
                  status: 'compiling',
                  logs,
                  mainFile: activeMainFile,
                  ...(userId ? { triggeredByUserId: userId } : {}),
                };
                this.realtimeService?.broadcastCompileProgress(
                  effectiveSpaceId,
                  progress,
                );
              },
            }
          : {}),
      },
    );
  }

  private async runScheduledCompile(params: {
    spaceId: string;
    plan: PlannedFileSet;
    target: CompileTargetKey;
    dto: CompilePageDto;
    engine: string | undefined;
    cacheKey: string;
    effectiveTimeoutMs: number;
    metricEngine: string;
    texLiveVersion: string;
    signal: AbortSignal;
    onLogChunk: (chunk: string) => void;
    userId?: string;
    scratchWorkspaceId: string;
    targetPageId?: string;
  }): Promise<ClsiCompileResult> {
    const {
      spaceId,
      plan,
      target,
      dto,
      engine,
      cacheKey,
      effectiveTimeoutMs,
      metricEngine,
      texLiveVersion,
      signal,
      onLogChunk,
      userId,
      scratchWorkspaceId,
      targetPageId,
    } = params;
    const mainFile = plan.mainFile;
    const dbSpaceId = spaceId.startsWith('adhoc-') ? 'default' : spaceId;

    if (dto.forceClean) {
      await this.runtime.cleanScratch(scratchWorkspaceId, signal);
    }

    const mergedFiles = await this.compileSource.hydrateFiles(
      dbSpaceId,
      plan,
      scratchWorkspaceId,
      {
        deltaOnlyOnDisk: !this.runtime.isRemoteEnabled() && !dto.forceClean,
      },
    );
    const rawMain = mergedFiles[mainFile] ?? dto.source ?? '';
    const source = Buffer.isBuffer(rawMain)
      ? rawMain.toString('utf8')
      : rawMain;

    const finalResult = await this.runtime.compile({
      spaceId,
      targetPageId,
      scratchWorkspaceId,
      mainFile,
      target,
      source,
      mergedFiles,
      fileHashes: plan.fileHashes,
      dto,
      engine,
      texLiveVersion,
      effectiveTimeoutMs,
      cacheKey,
      signal,
      onLogChunk,
    });

    this.metrics.record({
      engine: metricEngine,
      durationMs: finalResult.durationMs,
      success: finalResult.success,
      isCached: false,
      isTimeout: Boolean(finalResult.timedOut),
      pdfSizeBytes: finalResult.pdf
        ? Buffer.byteLength(finalResult.pdf, 'base64')
        : 0,
    });

    if (
      finalResult.success &&
      (finalResult.diagnosticsSummary?.totalErrors ?? 0) === 0 &&
      this.cache &&
      finalResult.pdf &&
      finalResult.pdf.length <= 2 * 1024 * 1024
    ) {
      void this.cache.set(cacheKey, finalResult, 300).catch((err: unknown) => {
        this.logger.warn(
          `CLSI Redis cache write failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }

    const formatted = await this.outputService.formatCompileResultForClient({
      result: finalResult,
      responseMode: dto.responseMode,
      spaceId,
      pageId: targetPageId,
      scratchWorkspaceId,
      target,
    });

    if (!spaceId.startsWith('adhoc-')) {
      broadcastPostCompileProgress({
        realtimeService: this.realtimeService,
        spaceId,
        mainFile,
        userId,
        finalResult,
        formatted,
      });
    }

    return formatted;
  }

  public async cancelCompile(
    pageOrSpaceId: string,
    userId?: string,
    authorizedSpaceId?: string,
    mainFile?: string,
  ): Promise<boolean> {
    const { effectiveSpaceId, scratchId } =
      await resolveWorkspaceScratchCoordinates(
        this.compileSource,
        authorizedSpaceId,
        pageOrSpaceId,
      );
    const targetKey = mainFile
      ? CompileTargetKey.from({ mainFile }).compileGroupKey(scratchId)
      : scratchId;

    let cancelledLocal = this.compileLock.cancel(targetKey, userId);
    if (
      !cancelledLocal &&
      !mainFile &&
      pageOrSpaceId &&
      pageOrSpaceId !== scratchId
    ) {
      cancelledLocal = this.compileLock.cancel(pageOrSpaceId, userId);
    }
    if (
      !cancelledLocal &&
      !mainFile &&
      effectiveSpaceId &&
      effectiveSpaceId !== scratchId
    ) {
      cancelledLocal = this.compileLock.cancel(effectiveSpaceId, userId);
    }

    if (
      this.runtime.isRemoteEnabled() &&
      (cancelledLocal ||
        !this.compileLock.hasActiveLockForOtherUser(targetKey, userId))
    ) {
      const cancelledRemote = await this.runtime.cancelCompile(
        scratchId,
        mainFile,
      );
      return cancelledLocal || cancelledRemote;
    }

    return cancelledLocal;
  }

  public async forwardSync(dto: ForwardSyncDto, authorizedSpaceId?: string) {
    return await this.synctexService.forwardSync(dto, authorizedSpaceId);
  }

  public async reverseSync(dto: ReverseSyncDto, authorizedSpaceId?: string) {
    return await this.synctexService.reverseSync(dto, authorizedSpaceId);
  }

  public async getWordCount(
    dto: ClsiWordCountDto,
    authorizedSpaceId?: string,
  ): Promise<{ success: boolean; stats?: WordCountStats; error?: string }> {
    return await this.wordCountService.count(dto, authorizedSpaceId);
  }

  public async listAuxFiles(spaceId: string, pageId?: string) {
    const { scratchId } = await resolveWorkspaceScratchCoordinates(
      this.compileSource,
      spaceId,
      pageId,
    );
    const files = await this.runtime.listAuxFiles(scratchId);
    return { files };
  }

  public async downloadAuxFile(
    spaceId: string,
    filename: string,
    res: FastifyReply,
    pageId?: string,
  ) {
    const { effectiveSpaceId, scratchId } =
      await resolveWorkspaceScratchCoordinates(
        this.compileSource,
        spaceId,
        pageId,
      );
    return await this.outputService.downloadAuxFile(
      effectiveSpaceId,
      filename,
      res,
      scratchId,
    );
  }

  public async readAuxFileBuffer(
    spaceId: string,
    filename: string,
    pageId?: string,
  ): Promise<Buffer | null> {
    return await this.runtime.readAuxFile(pageId || spaceId, filename, true);
  }

  public async getLastBuildSummary(
    spaceId: string,
    defaultMainFile = 'main.tex',
    pageId?: string,
  ): Promise<EditorLastBuildSummary> {
    return await this.outputService.getLastBuildSummary(
      spaceId,
      defaultMainFile,
      pageId,
    );
  }

  public async getHealthReport() {
    return this.runtime.getHealthReport();
  }

  public getMetricsSummary() {
    return this.metrics.getSummary();
  }

  public getPrometheusMetrics(): string {
    return this.metrics.toPrometheus();
  }

  public async cleanStaleScratch(options?: DiskUsageOptions) {
    return this.diskUsageCleaner.cleanStaleWorkspaces(options);
  }

  public async enforceScratchQuota(options?: DiskUsageOptions) {
    return this.diskUsageCleaner.enforceDiskQuota(options);
  }

  public async cleanScratch(
    spaceId: string,
    pageId?: string,
  ): Promise<{ success: boolean; spaceId: string }> {
    const { scratchId } = await resolveWorkspaceScratchCoordinates(
      this.compileSource,
      spaceId,
      pageId,
    );
    await this.runtime.cleanScratch(scratchId);
    return { success: true, spaceId: scratchId };
  }

  public async downloadAllArtifactsZip(
    spaceId: string,
    res: FastifyReply,
    pageId?: string,
  ): Promise<void> {
    const { effectiveSpaceId, scratchId } =
      await resolveWorkspaceScratchCoordinates(
        this.compileSource,
        spaceId,
        pageId,
      );
    return await this.outputService.downloadAllArtifactsZip(
      effectiveSpaceId,
      res,
      scratchId,
    );
  }
}

/**
 * modules/pages/clsi/services/clsi-container.service.ts
 * Standalone TeX Live container runtime service powering src/clsi.module.ts.
 */

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import {
  AlreadyCompilingError,
  AutoCompileShedError,
  CompileSupersededError,
  TooManyCompileRequestsError,
} from '../domain/errors';
import {
  assessLiveCompileCapacity,
  resolveHardwareCompileConcurrencyLimit,
} from './compile-lock.service';
import { CompilePageDto, ClsiWordCountDto } from '../dto/compile.dto';
import { ForwardSyncDto, ReverseSyncDto } from '../dto/synctex.dto';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { ClsiRepository } from '../clsi.repository';
import {
  DiskUsageCleaner,
  ScratchLockAdapter,
} from '../adapters/scratch-disk.adapter';
import { CompileService } from './compile.service';
import { LocalProcessRunner } from '../sandbox/local.sandbox';
import { LatexmkEngine } from '../adapters/latexmk.adapter';
import { ClsiHealthCheck } from '../adapters/health.adapter';
import { CompileLogParser } from '../domain/log-parser/tex-log.parser';
import { SynctexParser } from '../domain/synctex.parser';
import { TexWordCounter } from '../domain/word-count.engine';
import { TexcountCliAdapter } from '../adapters/texcount.adapter';
import { ClsiMetrics } from '../adapters/metrics.adapter';
import {
  resolveCompileTimeout,
  resolveCompileTimeoutLimits,
} from '../domain/compile.policy';
import {
  runContainerForwardSync,
  runContainerReverseSync,
  runContainerWordCount,
  sendContainerArtifactsZip,
  sendContainerAuxFile,
} from './clsi-container-io.helper';

export const DEFAULT_CONTAINER_SCRATCH_GC_INTERVAL_MS = 10 * 60 * 1000;

interface ClsiContainerInFlightSession {
  spaceId: string;
  compileGroup: string;
  abortController: AbortController;
  settled: Promise<void>;
}

@Injectable()
export class ClsiContainerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClsiContainerService.name);
  private readonly workspace: ClsiRepository;
  private readonly pipeline: CompileService;
  private readonly synctexParser = new SynctexParser();
  private readonly wordCounter = new TexWordCounter();
  private readonly texcountCli = new TexcountCliAdapter();
  public readonly diskUsageCleaner: DiskUsageCleaner;
  private readonly healthCheck: ClsiHealthCheck;
  private readonly metrics = new ClsiMetrics();
  private readonly compileConcurrencyLimit: number;
  private readonly autoShedThreshold: number;
  private readonly supersedeGraceMs = 3000;
  private readonly inFlightCompiles = new Map<
    string,
    ClsiContainerInFlightSession
  >();

  constructor() {
    const scratchDir =
      process.env.CLSI_SCRATCH_DIR ||
      process.env.SCRATCH_DIR ||
      '/tmp/clsi-scratch';
    const latexmkBin = process.env.LATEXMK_BIN || 'latexmk';

    const maxConcurrentEnv = Number(process.env.CLSI_MAX_CONCURRENT_COMPILES);
    this.compileConcurrencyLimit =
      Number.isFinite(maxConcurrentEnv) && maxConcurrentEnv >= 1
        ? Math.floor(maxConcurrentEnv)
        : resolveHardwareCompileConcurrencyLimit({ isRemoteProxy: false });
    this.autoShedThreshold = Math.max(
      1,
      Math.floor(this.compileConcurrencyLimit * 0.75),
    );

    const rawGcInterval = process.env.CLSI_SCRATCH_GC_INTERVAL_MS;
    const parsedGcInterval =
      rawGcInterval !== undefined
        ? Number(rawGcInterval)
        : DEFAULT_CONTAINER_SCRATCH_GC_INTERVAL_MS;
    const gcIntervalMs =
      Number.isFinite(parsedGcInterval) && parsedGcInterval >= 0
        ? Math.floor(parsedGcInterval)
        : DEFAULT_CONTAINER_SCRATCH_GC_INTERVAL_MS;

    const scratchLock = new ScratchLockAdapter();
    this.workspace = new ClsiRepository(scratchDir, scratchLock);
    const runner = new LocalProcessRunner();
    const latexmkEngine = new LatexmkEngine(runner, latexmkBin, 'pdflatex');

    this.diskUsageCleaner = new DiskUsageCleaner(scratchDir, gcIntervalMs);
    this.healthCheck = new ClsiHealthCheck(runner, scratchDir);
    this.pipeline = new CompileService(
      this.workspace,
      latexmkEngine,
      new CompileLogParser(),
      scratchLock,
    );
  }

  public onModuleInit(): void {
    this.diskUsageCleaner.onModuleInit();
  }

  public onModuleDestroy(): void {
    this.diskUsageCleaner.onModuleDestroy();
    for (const session of this.inFlightCompiles.values()) {
      session.abortController.abort();
    }
    this.inFlightCompiles.clear();
  }

  private async waitSettled(
    settled: Promise<void>,
    graceMs: number,
  ): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        settled,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, graceMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  public cancelCompile(spaceId: string, mainFile?: string): boolean {
    if (mainFile) {
      const targetGroup = CompileTargetKey.from({ mainFile }).compileGroupKey(
        spaceId,
      );
      const session = this.inFlightCompiles.get(targetGroup);
      if (!session) return false;
      session.abortController.abort();
      this.logger.log(`Cancelled in-flight compilation for "${targetGroup}"`);
      return true;
    }

    let cancelled = false;
    const prefix = `${spaceId}::`;
    for (const [key, session] of this.inFlightCompiles.entries()) {
      if (
        key === spaceId ||
        session.spaceId === spaceId ||
        key.startsWith(prefix)
      ) {
        session.abortController.abort();
        cancelled = true;
      }
    }
    if (cancelled) {
      this.logger.log(
        `Cancelled in-flight compilation(s) for project "${spaceId}"`,
      );
    }
    return cancelled;
  }

  public async compile(dto: CompilePageDto) {
    const spaceId = dto.pageId || dto.spaceId || 'default';
    const target = CompileTargetKey.from({
      mainFile: dto.mainFile,
      engine: dto.engine,
      draft: dto.draft,
    });
    const mainFile = target.mainFile;
    const compileGroup = target.compileGroupKey(spaceId);
    const source = dto.source || '';
    const files = dto.files || {};
    const requestedEngine = dto.engine;
    const effectiveTimeoutMs = resolveCompileTimeout(
      {
        requestedMs: dto.timeoutMs,
        priority: dto.priority,
        draft: dto.draft,
        syntaxOnly: dto.syntaxOnly,
      },
      resolveCompileTimeoutLimits(process.env),
    );

    const existing = this.inFlightCompiles.get(compileGroup);
    if (existing) {
      if (dto.forceClean) {
        existing.abortController.abort();
        await this.waitSettled(existing.settled, this.supersedeGraceMs);
      } else {
        throw new AlreadyCompilingError('compile in progress');
      }
    }

    const activeCount = this.inFlightCompiles.size;
    if (dto.priority === 'auto' && activeCount >= this.autoShedThreshold) {
      throw new AutoCompileShedError(activeCount, this.autoShedThreshold);
    }
    if (activeCount >= this.compileConcurrencyLimit) {
      throw new TooManyCompileRequestsError(
        'too many concurrent compile requests',
      );
    }
    if (activeCount >= 1) {
      const liveCapacity = assessLiveCompileCapacity({ isRemoteProxy: false });
      if (!liveCapacity.hasLiveMemoryHeadroom) {
        throw new TooManyCompileRequestsError(
          'too many concurrent compile requests',
        );
      }
    }

    const abortController = new AbortController();
    let markSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      markSettled = resolve;
    });
    const session: ClsiContainerInFlightSession = {
      spaceId,
      compileGroup,
      abortController,
      settled,
    };
    this.inFlightCompiles.set(compileGroup, session);

    try {
      if (abortController.signal.aborted) {
        throw new CompileSupersededError();
      }

      if (dto.forceClean) {
        await this.pipeline.runWithWorkspaceLock(
          spaceId,
          () => this.workspace.cleanScratch(spaceId),
          abortController.signal,
        );
      }

      this.logger.log(
        `Compiling ${compileGroup} using engine ${requestedEngine || 'auto'}`,
      );

      const pipelineResult = await this.pipeline.execute({
        spaceId,
        mainFile,
        engine: requestedEngine,
        texLiveVersion: dto.texLiveVersion || '2025',
        draft: dto.draft,
        syntaxOnly: dto.syntaxOnly,
        force: dto.forceClean,
        stopOnFirstError: dto.stopOnFirstError ?? false,
        timeoutMs: effectiveTimeoutMs,
        source,
        files,
        signal: abortController.signal,
      });

      this.metrics.record({
        engine: requestedEngine || 'pdflatex',
        durationMs: pipelineResult.durationMs,
        success: pipelineResult.success,
        isCached: false,
        isTimeout: Boolean(pipelineResult.timedOut),
        pdfSizeBytes: pipelineResult.pdf
          ? Buffer.byteLength(pipelineResult.pdf, 'base64')
          : 0,
      });

      return pipelineResult;
    } finally {
      if (this.inFlightCompiles.get(compileGroup) === session) {
        this.inFlightCompiles.delete(compileGroup);
      }
      markSettled();
    }
  }

  public async forwardSync(dto: ForwardSyncDto) {
    return runContainerForwardSync(this.workspace, this.synctexParser, dto);
  }

  public async reverseSync(dto: ReverseSyncDto) {
    return runContainerReverseSync(this.workspace, this.synctexParser, dto);
  }

  public async getWordCount(dto: ClsiWordCountDto) {
    return runContainerWordCount(this.texcountCli, this.wordCounter, dto);
  }

  public async listAuxFiles(spaceId: string) {
    const files = await this.workspace.listAuxFiles(spaceId);
    return { files };
  }

  public async downloadAuxFile(
    spaceId: string,
    filename: string,
    res: FastifyReply,
  ) {
    return sendContainerAuxFile(this.workspace, spaceId, filename, res);
  }

  public async cleanWorkspaceScratch(
    spaceId: string,
  ): Promise<{ success: boolean; spaceId: string }> {
    await this.pipeline.runWithWorkspaceLock(spaceId, () =>
      this.workspace.cleanScratch(spaceId),
    );
    return { success: true, spaceId };
  }

  public async downloadAllArtifactsZip(spaceId: string, res: FastifyReply) {
    return sendContainerArtifactsZip(this.workspace, spaceId, res);
  }

  public async getHealthReport() {
    const report = await this.healthCheck.checkHealth();
    return {
      ...report,
      queue: {
        capacity: this.compileConcurrencyLimit,
        active: this.inFlightCompiles.size,
        waiting: 0,
        waitingTenants: 0,
        inFlightProjects: this.inFlightCompiles.size,
      },
    };
  }

  public getMetricsSummary() {
    return this.metrics.getSummary();
  }

  public getPrometheusMetrics() {
    return this.metrics.toPrometheus();
  }

  public async cleanScratch() {
    const staleStats = await this.diskUsageCleaner.cleanStaleWorkspaces();
    const quotaStats = await this.diskUsageCleaner.enforceDiskQuota();
    return { staleStats, quotaStats };
  }
}

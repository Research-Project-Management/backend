/**
 * modules/pages/clsi/services/compile.service.ts
 * Coordinates the LaTeX compilation pipeline across LatexmkEngine, sandbox runners,
 * workspace repository, transactional build-state mementos, and pure domain policies.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import {
  BuildStateRecord,
  CompileOutcome,
  EngineRunResult,
  WorkspaceSyncStats,
} from '../domain/ports';
import { ClsiRepository } from '../clsi.repository';
import { LatexmkEngine } from '../adapters/latexmk.adapter';
import {
  OutputFileFinder,
  ScratchLockAbortedError,
  ScratchLockAdapter,
} from '../adapters/scratch-disk.adapter';
import {
  BibBackendDetector,
  DEFAULT_COMPILE_TIMEOUT_LIMITS,
} from '../domain/compile.policy';
import { CompileLogParser } from '../domain/log-parser/tex-log.parser';
import {
  CompilePipelineRequest,
  CompilePipelineResult,
  CompileResults,
  PreparedCompileInputs,
  enrichUnreachableRemoteFailure,
  harvestTargetCompileArtifacts,
  prepareCompilePipelineInputs,
} from './compile-harvest.helper';

export {
  type BuildStateRecord,
  type CompilePipelineRequest,
  type CompilePipelineResult,
  enrichUnreachableRemoteFailure,
};

const isAbortError = (err: unknown) =>
  (err instanceof Error && err.name === 'AbortError') ||
  err instanceof ScratchLockAbortedError;
const isEngineAborted = (res: EngineRunResult) =>
  Boolean(res.aborted || (res.killed && !res.timedOut));

export class CompileService {
  private readonly logger = new Logger(CompileService.name);

  constructor(
    private readonly workspace: ClsiRepository,
    private readonly latexmkEngine: LatexmkEngine,
    private readonly logParser: CompileLogParser = new CompileLogParser(),
    private readonly scratchLock: ScratchLockAdapter = new ScratchLockAdapter(),
    private readonly outputFileFinder: OutputFileFinder = new OutputFileFinder(),
  ) {}

  public async runWithWorkspaceLock<T>(
    spaceId: string,
    action: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const resolvedId = spaceId || 'default-project';
    return this.scratchLock.runWithLock(
      resolvedId,
      this.workspace.getScratchDir(resolvedId),
      action,
      { signal },
    );
  }

  private buildMemento(
    prepared: PreparedCompileInputs,
    draft: boolean,
    flags: { inProgress: boolean; success: boolean },
  ): BuildStateRecord {
    return {
      inProgress: flags.inProgress,
      success: flags.success,
      mainFile: prepared.mainFile,
      engine: prepared.resolvedEngine,
      draft,
      targetSlot: prepared.target.slot,
      timestamp: Date.now(),
    };
  }

  private async purgeOnAbortIfUnlocked(
    prepared: PreparedCompileInputs,
    draft: boolean,
  ): Promise<void> {
    const scratchDir = this.workspace.getScratchDir(prepared.spaceId);
    const dirStat = await fs.stat(scratchDir).catch(() => null);
    if (!dirStat) return;
    const lockStat = await fs
      .stat(path.join(scratchDir, '.project-lock'))
      .catch(() => null);
    if (lockStat && Date.now() - lockStat.mtimeMs < 5 * 60 * 1000) return;
    await this.workspace.purgeCorruptedAuxFiles(
      prepared.spaceId,
      prepared.inputFiles,
      prepared.target,
    );
    await this.workspace.writeBuildState(
      prepared.spaceId,
      this.buildMemento(prepared, draft, { inProgress: false, success: false }),
      prepared.target,
    );
  }

  public async execute(
    dto: CompilePipelineRequest,
  ): Promise<CompilePipelineResult> {
    const startTime = Date.now();
    const prepared = prepareCompilePipelineInputs(dto);
    const draft = dto.draft ?? false;
    if (dto.signal?.aborted) {
      await this.purgeOnAbortIfUnlocked(prepared, draft);
      return CompileResults.terminated(0);
    }

    if (prepared.workspaceFiles.length === 0) {
      const msg = `Main TeX document "${prepared.mainFile}" is missing or empty.`;
      return CompileResults.failure({
        outcome: 'validation-problems',
        error: msg,
        logs: '',
        diagnostics: [],
        validationIssues: [
          {
            code: 'mainFile',
            mainFile: prepared.mainFile,
            availableTexFiles: [],
            message: msg,
          },
        ],
        durationMs: Date.now() - startTime,
      });
    }

    const scratchDir = this.workspace.getScratchDir(prepared.spaceId);
    try {
      return await this.scratchLock.runWithLock(
        prepared.spaceId,
        scratchDir,
        async () => {
          const syncStats = await this.workspace.syncFiles(
            prepared.spaceId,
            prepared.workspaceFiles,
          );
          const prevBuildState = await this.workspace.readBuildState(
            prepared.spaceId,
            prepared.target,
          );

          const cached = await this.tryDiskCacheHit(
            dto,
            prepared,
            scratchDir,
            syncStats,
            prevBuildState,
            startTime,
          );
          if (cached) return cached;

          const shouldForce = await this.prepareScratchConfig(
            dto,
            prepared,
            scratchDir,
            syncStats,
            prevBuildState,
          );
          const compilerFlag = await this.resolveAvailableEngine(
            prepared.resolvedEngine,
          );
          if (!compilerFlag) {
            const errorMsg =
              'No supported TeX engine (latexmk/pdflatex) was found in PATH or sandbox runner. Please install TeX Live (latexmk), or configure CLSI_URL / Docker runner.';
            return CompileResults.failure({
              outcome: 'clsi-unavailable',
              error: errorMsg,
              logs: errorMsg,
              diagnostics: [],
              durationMs: Date.now() - startTime,
            });
          }

          await this.workspace.writeBuildState(
            prepared.spaceId,
            this.buildMemento(prepared, draft, {
              inProgress: true,
              success: false,
            }),
            prepared.target,
          );
          await this.workspace.unlinkStaleTargetOutputs(
            prepared.spaceId,
            prepared.target,
            prepared.inputFiles,
          );

          if (dto.signal?.aborted) {
            await this.workspace.purgeCorruptedAuxFiles(
              prepared.spaceId,
              prepared.inputFiles,
              prepared.target,
            );
            await this.workspace.writeBuildState(
              prepared.spaceId,
              this.buildMemento(prepared, draft, {
                inProgress: false,
                success: false,
              }),
              prepared.target,
            );
            return CompileResults.terminated(Date.now() - startTime);
          }

          const timeoutMs =
            dto.timeoutMs || DEFAULT_COMPILE_TIMEOUT_LIMITS.manualMs;
          const stopOnFirstError = dto.stopOnFirstError ?? false;
          const engineResult = await this.latexmkEngine.compile(
            {
              cwd: scratchDir,
              mainFile: prepared.mainFile,
              jobname: prepared.target.jobname,
              latexmkrcFile: prepared.target.latexmkrcFilename,
              timeoutMs,
              stopOnFirstError,
              draft,
              syntaxOnly: dto.syntaxOnly ?? false,
              force: shouldForce,
              compilerOverride: compilerFlag,
              texLiveVersion: dto.texLiveVersion,
              signal: dto.signal,
              onLogChunk: dto.onLogChunk,
            },
            compilerFlag,
          );

          return await this.resolveOutcome(
            dto,
            prepared,
            scratchDir,
            engineResult,
            timeoutMs,
            stopOnFirstError,
            Date.now() - startTime,
          );
        },
        { signal: dto.signal },
      );
    } catch (err: unknown) {
      if (dto.signal?.aborted || isAbortError(err)) {
        await this.purgeOnAbortIfUnlocked(prepared, draft);
        return CompileResults.terminated(Date.now() - startTime);
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `CompileService execution error for space ${prepared.spaceId}: ${message}`,
        err instanceof Error ? err.stack : undefined,
      );
      return CompileResults.failure({
        outcome: 'failure',
        error: message || 'Compilation execution failed',
        logs: message || 'Compilation execution failed',
        durationMs: Date.now() - startTime,
      });
    }
  }

  private async tryDiskCacheHit(
    dto: CompilePipelineRequest,
    prepared: PreparedCompileInputs,
    scratchDir: string,
    syncStats: WorkspaceSyncStats,
    prevBuildState: BuildStateRecord | null,
    startTime: number,
  ): Promise<CompilePipelineResult | null> {
    if (
      syncStats.written !== 0 ||
      syncStats.deleted !== 0 ||
      dto.syntaxOnly ||
      dto.force ||
      prevBuildState?.inProgress === true ||
      prevBuildState?.success !== true ||
      prevBuildState.mainFile !== prepared.mainFile ||
      prevBuildState.engine !== prepared.resolvedEngine ||
      prevBuildState.draft !== (dto.draft ?? false)
    ) {
      return null;
    }

    const pdfStat = await fs
      .stat(path.join(scratchDir, prepared.target.pdfFilename))
      .catch(() => null);
    if (!pdfStat || pdfStat.size <= 0) return null;

    const harvested = await harvestTargetCompileArtifacts({
      scratchDir,
      target: prepared.target,
      inputFiles: prepared.inputFiles,
      outputFileFinder: this.outputFileFinder,
      logParser: this.logParser,
      stopOnFirstError: dto.stopOnFirstError ?? false,
      fallbackLogs: '[CLSI Cache] Build up to date: workspace unchanged.',
    });
    if (!harvested.pdfBase64) return null;

    dto.onLogChunk?.(
      '[CLSI Cache] Build up to date: 0 source files modified. Returning cached output.',
    );
    return CompileResults.success({
      pdf: harvested.pdfBase64,
      synctex: harvested.synctexBase64,
      logs: harvested.logs,
      logMeta: harvested.logMeta,
      diagnostics: harvested.diagnostics,
      diagnosticsSummary: harvested.summary,
      outputFiles: harvested.discoveredFiles,
      durationMs: Date.now() - startTime,
    });
  }

  private async prepareScratchConfig(
    dto: CompilePipelineRequest,
    prepared: PreparedCompileInputs,
    scratchDir: string,
    syncStats: WorkspaceSyncStats,
    prevBuildState: BuildStateRecord | null,
  ): Promise<boolean> {
    if (prevBuildState?.inProgress === true) {
      await this.workspace.purgeCorruptedAuxFiles(
        prepared.spaceId,
        prepared.inputFiles,
        prepared.target,
      );
    } else if (
      prevBuildState &&
      prevBuildState.engine !== prepared.resolvedEngine
    ) {
      await this.workspace.cleanAuxBuildCache(
        prepared.spaceId,
        prepared.inputFiles,
        prepared.target,
      );
    }

    const shouldForceLatexmk = Boolean(
      dto.force ||
        dto.syntaxOnly ||
        prevBuildState?.inProgress === true ||
        !prevBuildState?.success ||
        prevBuildState.engine !== prepared.resolvedEngine ||
        prevBuildState.mainFile !== prepared.mainFile ||
        prevBuildState.draft !== (dto.draft ?? false) ||
        (syncStats.written === 0 && syncStats.deleted === 0),
    );

    await this.workspace.purgeExtraneousFiles(
      prepared.spaceId,
      prepared.inputFiles,
      prepared.target,
    );
    const scratchEntries = await fs.readdir(scratchDir).catch(() => undefined);
    const bibBackend = BibBackendDetector.detect(
      prepared.mainSource,
      scratchEntries,
      prepared.engineDetect.bibProgramHint,
    );
    const rawUserRc = dto.files?.['.latexmkrc'] ?? dto.files?.['latexmkrc'];
    const rcContent = BibBackendDetector.buildLatexmkrcContent(
      { engine: prepared.resolvedEngine, bibBackend, shellEscape: false },
      rawUserRc !== undefined
        ? Buffer.isBuffer(rawUserRc)
          ? rawUserRc.toString('utf8')
          : String(rawUserRc)
        : undefined,
    );
    await fs.writeFile(
      path.join(scratchDir, prepared.target.latexmkrcFilename),
      rcContent,
      'utf8',
    );
    return shouldForceLatexmk;
  }

  private async resolveOutcome(
    dto: CompilePipelineRequest,
    prepared: PreparedCompileInputs,
    scratchDir: string,
    engineResult: EngineRunResult,
    timeoutMs: number,
    stopOnFirstError: boolean,
    durationMs: number,
  ): Promise<CompilePipelineResult> {
    const fallbackLogs = engineResult.stderr
      ? `${engineResult.stdout || ''}\n${engineResult.stderr}`
      : engineResult.stdout || '';
    const isAborted =
      isEngineAborted(engineResult) || Boolean(dto.signal?.aborted);
    const draft = dto.draft ?? false;
    const persistBuildState = (success: boolean) =>
      this.workspace.writeBuildState(
        prepared.spaceId,
        this.buildMemento(prepared, draft, { inProgress: false, success }),
        prepared.target,
      );

    if (engineResult.timedOut || isAborted) {
      const harvested = await harvestTargetCompileArtifacts({
        scratchDir,
        target: prepared.target,
        inputFiles: prepared.inputFiles,
        outputFileFinder: this.outputFileFinder,
        logParser: this.logParser,
        stopOnFirstError,
        fallbackLogs,
        shellEscapeAdvisories: prepared.shellEscapeAdvisories,
      });
      await this.workspace.purgeCorruptedAuxFiles(
        prepared.spaceId,
        prepared.inputFiles,
        prepared.target,
      );
      await persistBuildState(false);

      if (!engineResult.timedOut && isAborted) {
        return CompileResults.terminated(durationMs);
      }
      return CompileResults.failure({
        outcome: 'timedout',
        error:
          harvested.diagnostics.find((d) => d.severity === 'error')?.message ||
          `Compilation timed out after ${timeoutMs}ms`,
        logs: harvested.logs,
        logMeta: harvested.logMeta,
        diagnostics:
          harvested.diagnostics.length > 0 ? harvested.diagnostics : undefined,
        diagnosticsSummary: harvested.summary,
        durationMs,
        timedOut: true,
      });
    }

    const harvested = await harvestTargetCompileArtifacts({
      scratchDir,
      target: prepared.target,
      inputFiles: prepared.inputFiles,
      outputFileFinder: this.outputFileFinder,
      logParser: this.logParser,
      stopOnFirstError,
      fallbackLogs,
      shellEscapeAdvisories: prepared.shellEscapeAdvisories,
    });

    if (engineResult.pdfGenerated && harvested.pdfBase64) {
      const hasErrors = harvested.summary.totalErrors > 0;
      await persistBuildState(!hasErrors);
      if (hasErrors) {
        return CompileResults.failure({
          outcome:
            stopOnFirstError && engineResult.exitCode !== 0
              ? 'stopped-on-first-error'
              : 'failure',
          error:
            harvested.diagnostics.find((d) => d.severity === 'error')
              ?.message || 'LaTeX compilation completed with errors',
          pdf: harvested.pdfBase64,
          synctex: harvested.synctexBase64,
          logs: harvested.logs,
          logMeta: harvested.logMeta,
          diagnostics: harvested.diagnostics,
          diagnosticsSummary: harvested.summary,
          outputFiles: harvested.discoveredFiles,
          durationMs,
        });
      }
      return CompileResults.success({
        pdf: harvested.pdfBase64,
        synctex: harvested.synctexBase64,
        logs: harvested.logs,
        logMeta: harvested.logMeta,
        diagnostics: harvested.diagnostics,
        diagnosticsSummary: harvested.summary,
        outputFiles: harvested.discoveredFiles,
        durationMs,
      });
    }

    const outcome: CompileOutcome =
      stopOnFirstError && engineResult.exitCode !== 0
        ? 'stopped-on-first-error'
        : 'failure';
    await persistBuildState(false);

    return CompileResults.failure({
      outcome,
      error:
        harvested.diagnostics.find((d) => d.severity === 'error')?.message ||
        'LaTeX compilation failed to produce a PDF',
      pdf: harvested.pdfBase64,
      synctex: harvested.synctexBase64,
      logs: harvested.logs,
      logMeta: harvested.logMeta,
      diagnostics:
        harvested.diagnostics.length > 0 ? harvested.diagnostics : undefined,
      diagnosticsSummary: harvested.summary,
      outputFiles: harvested.discoveredFiles,
      durationMs,
      timedOut: false,
    });
  }

  private async resolveAvailableEngine(
    preferred: 'pdflatex' | 'xelatex' | 'lualatex',
  ): Promise<'pdflatex' | 'xelatex' | 'lualatex' | null> {
    if (!(await this.latexmkEngine.isAvailable())) return null;
    return preferred === 'xelatex' || preferred === 'lualatex'
      ? preferred
      : 'pdflatex';
  }
}

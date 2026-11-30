/**
 * modules/pages/clsi/services/compile-lock.service.ts
 * Overleaf-parity per-(compileGroup, userId) Compile Lock & Fail-Fast Concurrency Manager.
 */

import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  AlreadyCompilingError,
  AutoCompileShedError,
  CompileAbortedError,
  CompilePriority,
  CompileRateLimitExceededError,
  CompileSupersededError,
  TooManyCompileRequestsError,
} from '../domain/errors';
import { resolveCompileTimeoutLimits } from '../domain/compile.policy';
import {
  type LiveCompileCapacityAssessment,
  type ResolveCompileConcurrencyOptions,
  assessLiveCompileCapacity,
  hasRemoteClsiConfig,
  resolveHardwareCompileConcurrencyLimit,
} from './compile-capacity.helper';

export {
  type LiveCompileCapacityAssessment,
  type ResolveCompileConcurrencyOptions,
  assessLiveCompileCapacity,
  hasRemoteClsiConfig,
  resolveHardwareCompileConcurrencyLimit,
};

const LOCK_EXPIRY_BUFFER_MS = 60_000;

export function getCompileName(spaceId: string, userId?: string): string {
  if (userId != null && userId !== '') {
    return `${spaceId}-${userId}`;
  }
  return spaceId;
}

export interface InFlightCompileSession {
  compileKey: string;
  spaceId: string;
  userId?: string;
  priority: CompilePriority;
  abortController: AbortController;
  startedAt: number;
  expiresAt: number;
  settled: Promise<void>;
  isExpired(): boolean;
  waitForRelease(): Promise<void>;
}

export interface CompileLockOptions {
  priority?: CompilePriority;
  forceClean?: boolean;
  onLogFlush?: (logs: string[]) => void;
  externalSignal?: AbortSignal;
}

export interface CompileLockConfig {
  maxCompilesPerMinute?: number;
  minIntervalBetweenCompilesMs?: number;
  maxConcurrentCompiles?: number;
  isRemoteProxy?: boolean;
  supersedeGraceMs?: number;
  lockTimeoutMs?: number;
  autoShedThreshold?: number;
  logChunkFlushIntervalMs?: number;
  maxLogChunkBytes?: number;
}

@Injectable()
export class CompileLockService implements OnModuleDestroy {
  private readonly logger = new Logger(CompileLockService.name);
  private readonly locks = new Map<string, InFlightCompileSession>();
  private readonly compileTimestamps = new Map<string, number[]>();

  private readonly compileConcurrencyLimit: number;
  private readonly isRemoteProxy?: boolean;
  private readonly maxPerMinute: number;
  private readonly minIntervalMs: number;
  private readonly supersedeGraceMs: number;
  private readonly lockTimeoutMs: number;
  private readonly autoShedThreshold: number;
  private readonly logChunkFlushIntervalMs: number;
  private readonly maxLogChunkBytes: number;

  constructor(@Optional() config?: CompileLockConfig) {
    this.isRemoteProxy = config?.isRemoteProxy;
    this.maxPerMinute = config?.maxCompilesPerMinute ?? 20;
    this.minIntervalMs = config?.minIntervalBetweenCompilesMs ?? 1000;
    this.supersedeGraceMs = config?.supersedeGraceMs ?? 3000;
    this.lockTimeoutMs =
      config?.lockTimeoutMs ??
      resolveCompileTimeoutLimits(process.env).manualMs + LOCK_EXPIRY_BUFFER_MS;
    this.logChunkFlushIntervalMs = config?.logChunkFlushIntervalMs ?? 300;
    this.maxLogChunkBytes = config?.maxLogChunkBytes ?? 4096;

    const defaultConcurrency = resolveHardwareCompileConcurrencyLimit({
      isRemoteProxy: config?.isRemoteProxy,
    });

    this.compileConcurrencyLimit = Math.max(
      1,
      Math.floor(config?.maxConcurrentCompiles ?? defaultConcurrency),
    );
    this.autoShedThreshold =
      config?.autoShedThreshold ??
      Math.max(1, Math.floor(this.compileConcurrencyLimit * 0.75));
  }

  public onModuleDestroy(): void {
    for (const session of this.locks.values()) {
      session.abortController.abort();
    }
    this.locks.clear();
    this.compileTimestamps.clear();
  }

  private pruneExpiredLocks(): void {
    for (const [key, lock] of this.locks.entries()) {
      if (lock.isExpired()) {
        this.logger.warn(`Compile lock expired for "${key}"`);
        lock.abortController.abort();
        this.locks.delete(key);
      }
    }
  }

  private checkConcurrencyLimit(spaceId: string): void {
    this.pruneExpiredLocks();
    if (this.locks.size >= this.compileConcurrencyLimit) {
      throw this.toHttpException(
        new TooManyCompileRequestsError('too many concurrent compile requests'),
        spaceId,
      );
    }

    if (this.locks.size >= 1) {
      const liveCapacity = assessLiveCompileCapacity({
        isRemoteProxy: this.isRemoteProxy,
      });
      if (!liveCapacity.hasLiveMemoryHeadroom) {
        this.logger.warn(
          `[LiveMemoryBackpressure] Shedding concurrent compile for "${spaceId}" (active=${this.locks.size}, freeMemMB=${Math.round(liveCapacity.liveFreeMemoryBytes / (1024 * 1024))})`,
        );
        throw this.toHttpException(
          new TooManyCompileRequestsError(
            'too many concurrent compile requests',
          ),
          spaceId,
        );
      }
    }
  }

  public async runWithLock<T>(
    spaceId: string,
    userId: string | undefined,
    executeFn: (
      signal: AbortSignal,
      onLogChunk: (chunk: string) => void,
    ) => Promise<T>,
    options?: CompileLockOptions,
  ): Promise<T> {
    const priority: CompilePriority = options?.priority ?? 'manual';
    const compileKey = getCompileName(spaceId, userId);

    const currentLock = this.locks.get(compileKey);
    if (currentLock != null) {
      if (currentLock.isExpired()) {
        this.logger.warn(`Compile lock expired for "${compileKey}"`);
        currentLock.abortController.abort();
        this.locks.delete(compileKey);
      } else if (options?.forceClean) {
        this.logger.log(
          `Stopping active compile for "${compileKey}" before forceClean`,
        );
        currentLock.abortController.abort();
        await this.waitSettled(
          currentLock.waitForRelease(),
          this.supersedeGraceMs,
        );
      } else {
        throw this.toHttpException(
          new AlreadyCompilingError('compile in progress'),
          spaceId,
        );
      }
    }

    this.pruneExpiredLocks();
    const activeCount = this.locks.size;
    if (priority === 'auto' && activeCount >= this.autoShedThreshold) {
      throw this.toHttpException(
        new AutoCompileShedError(activeCount, this.autoShedThreshold),
        spaceId,
      );
    }

    this.checkConcurrencyLimit(spaceId);
    this.checkRateLimit(compileKey);

    const now = Date.now();
    const abortController = new AbortController();
    const externalSignal = options?.externalSignal;
    const onExternalAbort = () => abortController.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        abortController.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, {
          once: true,
        });
      }
    }
    let markSettled!: () => void;
    const settled = new Promise<void>((resolve) => (markSettled = resolve));
    const expiresAt = now + this.lockTimeoutMs;

    const session: InFlightCompileSession = {
      compileKey,
      spaceId,
      userId,
      priority,
      abortController,
      startedAt: now,
      expiresAt,
      settled,
      isExpired: () => Date.now() >= expiresAt,
      waitForRelease: () => settled,
    };
    this.locks.set(compileKey, session);

    let pendingLogBuffer = '';
    let flushTimer: NodeJS.Timeout | undefined;
    const clearFlushTimer = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      pendingLogBuffer = '';
    };
    const flushLogChunks = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      if (!pendingLogBuffer || abortController.signal.aborted) {
        pendingLogBuffer = '';
        return;
      }
      const payload = pendingLogBuffer;
      pendingLogBuffer = '';
      options?.onLogFlush?.([payload]);
    };

    try {
      if (abortController.signal.aborted) {
        throw this.toHttpException(new CompileAbortedError(), spaceId);
      }

      const onLogChunk = (chunk: string) => {
        if (abortController.signal.aborted || !chunk) return;
        const combined = pendingLogBuffer + chunk;
        pendingLogBuffer =
          combined.length > this.maxLogChunkBytes
            ? combined.slice(combined.length - this.maxLogChunkBytes)
            : combined;
        if (!flushTimer) {
          flushTimer = setTimeout(flushLogChunks, this.logChunkFlushIntervalMs);
          flushTimer.unref?.();
        }
      };

      options?.onLogFlush?.(['[CLSI] Compilation started...']);
      return await executeFn(abortController.signal, onLogChunk);
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      clearFlushTimer();
      if (this.locks.get(compileKey) === session) {
        this.locks.delete(compileKey);
      }
      markSettled();
    }
  }

  public hasActiveLockForOtherUser(spaceId: string, userId?: string): boolean {
    if (!userId) return false;
    this.pruneExpiredLocks();
    const targetPrefix = `${spaceId}::`;
    for (const session of this.locks.values()) {
      const sameWorkspace =
        session.spaceId === spaceId || session.spaceId.startsWith(targetPrefix);
      if (sameWorkspace && session.userId && session.userId !== userId) {
        return true;
      }
    }
    return false;
  }

  public cancel(spaceId: string, userId?: string): boolean {
    const exactKey = getCompileName(spaceId, userId);
    let cancelled = false;
    const exactSession = this.locks.get(exactKey);
    if (exactSession) {
      exactSession.abortController.abort();
      this.locks.delete(exactKey);
      this.logger.log(`Manually cancelled compilation for "${exactKey}"`);
      cancelled = true;
    }

    const targetPrefix = `${spaceId}::`;
    for (const [key, session] of this.locks.entries()) {
      const matchesGroup =
        session.spaceId === spaceId || session.spaceId.startsWith(targetPrefix);
      const matchesUser =
        userId === undefined || userId === ''
          ? session.userId === undefined || session.userId === ''
          : session.userId === userId;
      if (matchesGroup && matchesUser) {
        session.abortController.abort();
        this.locks.delete(key);
        this.logger.log(`Manually cancelled compilation for "${key}"`);
        cancelled = true;
      }
    }
    return cancelled;
  }

  private async waitSettled(settled: Promise<void>, graceMs: number) {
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

  private toHttpException(err: unknown, spaceId: string): Error {
    if (err instanceof AlreadyCompilingError) {
      return new HttpException(
        { code: err.code, status: err.status, message: err.message },
        423,
      );
    }
    if (err instanceof TooManyCompileRequestsError) {
      this.logger.warn(
        `[Backpressure] Exceeded compiler concurrency limit (${this.compileConcurrencyLimit}) – rejecting project "${spaceId}"`,
      );
      return new HttpException(
        { code: err.code, status: err.status, message: err.message },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (
      err instanceof CompileAbortedError ||
      err instanceof CompileSupersededError
    ) {
      return new HttpException(
        {
          code: 'COMPILE_SUPERSEDED',
          message: 'Compilation superseded by a newer request',
        },
        HttpStatus.CONFLICT,
      );
    }
    if (err instanceof CompileRateLimitExceededError) {
      return new HttpException(
        { code: err.code, message: err.message },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (err instanceof AutoCompileShedError) {
      return new HttpException(
        { code: err.code, status: err.status, message: err.message },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return err instanceof Error ? err : new Error(String(err));
  }

  private checkRateLimit(compileKey: string): void {
    const now = Date.now();
    const windowStart = now - 60000;
    const existing = this.compileTimestamps.get(compileKey) ?? [];
    const timestamps = existing.filter((t) => t > windowStart);
    this.compileTimestamps.set(compileKey, timestamps);

    if (this.compileTimestamps.size > 500) {
      this.pruneStaleTimestamps(windowStart);
    }

    if (timestamps.length >= this.maxPerMinute) {
      throw this.toHttpException(
        new CompileRateLimitExceededError(this.maxPerMinute),
        compileKey,
      );
    }

    const lastCompile = timestamps[timestamps.length - 1];
    if (lastCompile && now - lastCompile < this.minIntervalMs) {
      this.logger.debug(
        `[Debounce] "${compileKey}" requested compile within debounce window (${now - lastCompile}ms < ${this.minIntervalMs}ms).`,
      );
    }

    timestamps.push(now);
  }

  private pruneStaleTimestamps(windowStart: number): void {
    for (const [id, ts] of this.compileTimestamps.entries()) {
      if (ts.length === 0 || ts.every((t) => t <= windowStart)) {
        this.compileTimestamps.delete(id);
      }
    }
  }
}

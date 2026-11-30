/**
 * modules/pages/clsi/adapters/scratch-disk.adapter.ts
 * File-system adapters for CLSI scratch directories:
 * - ScratchLockAdapter (.project-lock concurrency guard)
 * - DiskUsageCleaner (stale scratch TTL & disk quota GC)
 * - OutputFileFinder (generated LaTeX output discovery)
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PagesDomainError } from '@/modules/pages/core';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { SafePath } from '../domain/path.policy';
import { DiscoveredOutputFile } from '../domain/ports';

export interface LockOptions {
  intervalMs?: number;
  maxWaitMs?: number;
  staleMs?: number;
  signal?: AbortSignal;
}

export class ScratchLockAdapter {
  private static readonly LOCK_FILENAME = '.project-lock';
  private static readonly DEFAULT_INTERVAL_MS = 50;
  private static readonly DEFAULT_MAX_WAIT_MS = 30000;
  private static readonly DEFAULT_STALE_MS = 5 * 60 * 1000;

  public async runWithLock<T>(
    spaceId: string,
    scratchDir: string,
    action: () => Promise<T>,
    options?: LockOptions,
  ): Promise<T> {
    const unlock = await this.acquire(spaceId, scratchDir, options);
    try {
      return await action();
    } finally {
      await unlock();
    }
  }

  public async acquire(
    spaceId: string,
    scratchDir: string,
    options?: LockOptions,
  ): Promise<() => Promise<void>> {
    const interval =
      options?.intervalMs ?? ScratchLockAdapter.DEFAULT_INTERVAL_MS;
    const maxWait =
      options?.maxWaitMs ?? ScratchLockAdapter.DEFAULT_MAX_WAIT_MS;
    const staleMs = options?.staleMs ?? ScratchLockAdapter.DEFAULT_STALE_MS;
    const signal = options?.signal;

    const lockPath = path.join(scratchDir, ScratchLockAdapter.LOCK_FILENAME);
    const startTime = Date.now();
    const lockToken = crypto.randomUUID();

    while (Date.now() - startTime < maxWait) {
      if (signal?.aborted) {
        throw new ScratchLockAbortedError(spaceId);
      }

      try {
        const lockInfo = JSON.stringify({
          spaceId,
          pid: process.pid,
          token: lockToken,
          acquiredAt: new Date().toISOString(),
          timestamp: Date.now(),
        });
        await fs.writeFile(lockPath, lockInfo, { flag: 'wx' });

        return async () => {
          const raw = await fs.readFile(lockPath, 'utf8').catch(() => null);
          if (!raw) return;
          try {
            const parsed = JSON.parse(raw) as { token?: string };
            if (!parsed.token || parsed.token === lockToken) {
              await fs.unlink(lockPath).catch(() => undefined);
            }
          } catch (_parseErr) {
            // Malformed lockfile can be safely removed by the holder
            await fs.unlink(lockPath).catch(() => undefined);
          }
        };
      } catch (err: unknown) {
        const errCode = (err as { code?: string })?.code;
        if (
          errCode === 'EEXIST' ||
          errCode === 'EPERM' ||
          errCode === 'EBUSY'
        ) {
          const stat = await fs.stat(lockPath).catch(() => null);
          if (!stat) {
            continue;
          }
          if (Date.now() - stat.mtimeMs > staleMs) {
            const staleRename = `${lockPath}.stale.${process.pid}.${Date.now()}`;
            await fs.rename(lockPath, staleRename).catch(() => undefined);
            await fs.unlink(staleRename).catch(() => undefined);
            continue;
          }

          await new Promise((resolve) => setTimeout(resolve, interval));
        } else if (errCode === 'ENOENT') {
          await fs.mkdir(scratchDir, { recursive: true });
        } else {
          throw err;
        }
      }
    }

    throw new ScratchLockTimeoutError(spaceId, maxWait);
  }
}

export class ScratchLockAbortedError extends PagesDomainError {
  constructor(public readonly spaceId: string) {
    super(`Project lock acquisition aborted for "${spaceId}"`, {
      code: 'PROJECT_LOCK_ABORTED',
      statusCode: 499,
    });
  }
}

export class ScratchLockTimeoutError extends PagesDomainError {
  constructor(spaceId: string, maxWait: number) {
    super(
      `Project compilation lock timed out after ${maxWait}ms for project "${spaceId}". Another compilation is currently in progress.`,
      {
        code: 'PROJECT_LOCK_TIMEOUT',
        statusCode: 409,
      },
    );
  }
}

export interface CleanStats {
  scannedWorkspaces: number;
  cleanedWorkspaces: number;
  freedBytes: number;
  skippedLocked: number;
}

export interface DiskUsageOptions {
  maxAgeMs?: number;
  maxBytes?: number;
  targetBytes?: number;
}

interface ProjectDirInfo {
  spaceId: string;
  fullPath: string;
  sizeBytes: number;
  lastModifiedMs: number;
  isLocked: boolean;
}

export class DiskUsageCleaner implements OnModuleInit, OnModuleDestroy {
  private static readonly DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  private static readonly DEFAULT_MAX_BYTES = 5 * 1024 * 1024 * 1024;
  private static readonly DEFAULT_TARGET_BYTES = 3 * 1024 * 1024 * 1024;
  public static readonly DEFAULT_GC_INTERVAL_MS = 6 * 60 * 60 * 1000;

  private readonly logger = new Logger(DiskUsageCleaner.name);
  private gcTimer: NodeJS.Timeout | null = null;
  private gcInFlight = false;

  constructor(
    private readonly baseScratchDir: string = path.join(
      os.tmpdir(),
      'clsi-scratch',
    ),
    public readonly gcIntervalMs: number = 0,
  ) {}

  public onModuleInit(): void {
    if (!Number.isFinite(this.gcIntervalMs) || this.gcIntervalMs <= 0) return;
    if (this.gcTimer) return;

    this.gcTimer = setInterval(() => {
      if (this.gcInFlight) return;
      this.gcInFlight = true;
      void this.runMaintenanceCycle()
        .then((stats) => {
          if (stats.cleanedWorkspaces > 0) {
            this.logger.log(
              `Scheduled scratch GC cleaned ${stats.cleanedWorkspaces} workspace(s), freed ${stats.freedBytes} bytes.`,
            );
          }
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Scheduled scratch GC failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        })
        .finally(() => {
          this.gcInFlight = false;
        });
    }, this.gcIntervalMs);
    this.gcTimer.unref();
  }

  public onModuleDestroy(): void {
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
  }

  public async runMaintenanceCycle(
    options?: DiskUsageOptions,
  ): Promise<CleanStats> {
    const maxAgeMs = options?.maxAgeMs ?? DiskUsageCleaner.DEFAULT_MAX_AGE_MS;
    const maxBytes = options?.maxBytes ?? DiskUsageCleaner.DEFAULT_MAX_BYTES;
    const targetBytes =
      options?.targetBytes ?? DiskUsageCleaner.DEFAULT_TARGET_BYTES;
    const now = Date.now();

    const stats: CleanStats = {
      scannedWorkspaces: 0,
      cleanedWorkspaces: 0,
      freedBytes: 0,
      skippedLocked: 0,
    };

    const projects = await this.listProjects();
    stats.scannedWorkspaces = projects.length;

    const activeProjects: ProjectDirInfo[] = [];
    for (const project of projects) {
      if (project.isLocked) {
        stats.skippedLocked++;
        activeProjects.push(project);
        continue;
      }

      if (now - project.lastModifiedMs > maxAgeMs) {
        const removed = await fs
          .rm(project.fullPath, { recursive: true, force: true })
          .then(
            () => true,
            () => false,
          );
        if (removed) {
          stats.cleanedWorkspaces++;
          stats.freedBytes += project.sizeBytes;
          continue;
        }
      }
      activeProjects.push(project);
    }

    let totalBytes = activeProjects.reduce((sum, p) => sum + p.sizeBytes, 0);
    if (totalBytes <= maxBytes) {
      return stats;
    }

    const sortedActive = [...activeProjects].sort(
      (a, b) => a.lastModifiedMs - b.lastModifiedMs,
    );
    for (const project of sortedActive) {
      if (totalBytes <= targetBytes) break;
      if (project.isLocked) continue;

      const removed = await fs
        .rm(project.fullPath, { recursive: true, force: true })
        .then(
          () => true,
          () => false,
        );
      if (removed) {
        stats.cleanedWorkspaces++;
        stats.freedBytes += project.sizeBytes;
        totalBytes -= project.sizeBytes;
      }
    }

    return stats;
  }

  public async cleanStaleWorkspaces(
    options?: DiskUsageOptions,
  ): Promise<CleanStats> {
    const maxAgeMs = options?.maxAgeMs ?? DiskUsageCleaner.DEFAULT_MAX_AGE_MS;
    const now = Date.now();
    const stats: CleanStats = {
      scannedWorkspaces: 0,
      cleanedWorkspaces: 0,
      freedBytes: 0,
      skippedLocked: 0,
    };

    const projects = await this.listProjects();
    stats.scannedWorkspaces = projects.length;

    for (const project of projects) {
      if (project.isLocked) {
        stats.skippedLocked++;
        continue;
      }

      if (now - project.lastModifiedMs > maxAgeMs) {
        const removed = await fs
          .rm(project.fullPath, { recursive: true, force: true })
          .then(
            () => true,
            () => false,
          );
        if (removed) {
          stats.cleanedWorkspaces++;
          stats.freedBytes += project.sizeBytes;
        }
      }
    }

    return stats;
  }

  public async enforceDiskQuota(
    options?: DiskUsageOptions,
  ): Promise<CleanStats> {
    const maxBytes = options?.maxBytes ?? DiskUsageCleaner.DEFAULT_MAX_BYTES;
    const targetBytes =
      options?.targetBytes ?? DiskUsageCleaner.DEFAULT_TARGET_BYTES;

    const stats: CleanStats = {
      scannedWorkspaces: 0,
      cleanedWorkspaces: 0,
      freedBytes: 0,
      skippedLocked: 0,
    };

    const projects = await this.listProjects();
    stats.scannedWorkspaces = projects.length;

    let totalBytes = projects.reduce((sum, p) => sum + p.sizeBytes, 0);
    if (totalBytes <= maxBytes) {
      return stats;
    }

    const sortedProjects = [...projects].sort(
      (a, b) => a.lastModifiedMs - b.lastModifiedMs,
    );

    for (const project of sortedProjects) {
      if (totalBytes <= targetBytes) break;
      if (project.isLocked) {
        stats.skippedLocked++;
        continue;
      }

      const removed = await fs
        .rm(project.fullPath, { recursive: true, force: true })
        .then(
          () => true,
          () => false,
        );
      if (removed) {
        stats.cleanedWorkspaces++;
        stats.freedBytes += project.sizeBytes;
        totalBytes -= project.sizeBytes;
      }
    }

    return stats;
  }

  private async listProjects(): Promise<ProjectDirInfo[]> {
    const entries = await fs
      .readdir(this.baseScratchDir, { withFileTypes: true })
      .catch(() => null);
    if (!entries) return [];

    const projects: ProjectDirInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const fullPath = path.join(this.baseScratchDir, entry.name);
      const lockPath = path.join(fullPath, '.project-lock');
      const lockStat = await fs.stat(lockPath).catch(() => null);
      const isLocked = lockStat
        ? Date.now() - lockStat.mtimeMs < 5 * 60 * 1000
        : false;

      const { sizeBytes, latestMtime } = await this.calcDirSize(fullPath);
      projects.push({
        spaceId: entry.name,
        fullPath,
        sizeBytes,
        lastModifiedMs: latestMtime,
        isLocked,
      });
    }

    return projects;
  }

  private async calcDirSize(
    dirPath: string,
  ): Promise<{ sizeBytes: number; latestMtime: number }> {
    const dirStat = await fs.stat(dirPath).catch(() => null);
    let sizeBytes = 0;
    let latestMtime = dirStat?.mtimeMs ?? 0;

    const entries = await fs
      .readdir(dirPath, { withFileTypes: true })
      .catch(() => null);
    if (!entries) return { sizeBytes, latestMtime };

    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      const stat = await fs.stat(full).catch(() => null);
      if (!stat) continue;
      if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;

      if (entry.isDirectory()) {
        const sub = await this.calcDirSize(full);
        sizeBytes += sub.sizeBytes;
        if (sub.latestMtime > latestMtime) latestMtime = sub.latestMtime;
      } else if (entry.isFile()) {
        sizeBytes += stat.size;
      }
    }

    return { sizeBytes, latestMtime };
  }
}

export class OutputFileFinder {
  public async find(
    scratchDir: string,
    inputFiles: string[],
    target: CompileTargetKey = CompileTargetKey.from(),
  ): Promise<DiscoveredOutputFile[]> {
    const inputSet = new Set(
      inputFiles.map((f) => SafePath.normalizeRelPath(f)),
    );

    const discovered: DiscoveredOutputFile[] = [];
    await this.scanDir(scratchDir, '', inputSet, target, discovered);

    return discovered.sort((a, b) => {
      if (a.isMainPdf) return -1;
      if (b.isMainPdf) return 1;
      if (a.isLog) return -1;
      if (b.isLog) return 1;
      if (a.isSynctex) return -1;
      if (b.isSynctex) return 1;
      return a.path.localeCompare(b.path);
    });
  }

  private async scanDir(
    baseDir: string,
    relDir: string,
    inputSet: Set<string>,
    target: CompileTargetKey,
    results: DiscoveredOutputFile[],
  ): Promise<void> {
    const currentDir = relDir ? path.join(baseDir, relDir) : baseDir;
    const entries = await fs
      .readdir(currentDir, { withFileTypes: true })
      .catch(() => null);
    if (!entries) return;

    for (const entry of entries) {
      if (
        CompileTargetKey.isInternalStateFile(entry.name) ||
        entry.isSymbolicLink()
      ) {
        continue;
      }

      const entryRelPath = relDir
        ? `${relDir}/${entry.name}`.replace(/\\/g, '/')
        : entry.name.replace(/\\/g, '/');
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        await this.scanDir(baseDir, entryRelPath, inputSet, target, results);
      } else if (entry.isFile() && !inputSet.has(entryRelPath)) {
        const stat = await fs.lstat(fullPath).catch(() => null);
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
        results.push({
          path: entryRelPath,
          size: stat.size,
          mtime: stat.mtime,
          isMainPdf: entryRelPath === target.pdfFilename,
          isLog: entryRelPath === target.logFilename,
          isSynctex:
            entryRelPath === target.synctexGzFilename ||
            entryRelPath === target.synctexPlainFilename,
        });
      }
    }
  }
}

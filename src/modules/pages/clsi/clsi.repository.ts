/**
 * modules/pages/clsi/clsi.repository.ts
 * Repository managing local filesystem scratch workspaces with Overleaf ResourceWriter
 * incremental MD5 hashing, multi-target build state mementos, recursive aux recovery,
 * and ScratchLock-guarded atomic artifact persistence.
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  AuxFileInfo,
  BuildStateRecord,
  CachedCompileArtifacts,
  WorkspaceFile,
  WorkspaceSyncStats,
} from './domain/ports';
import { CompileTargetKey } from './domain/compile-target.vo';
import { SafePath } from './domain/path.policy';
import {
  assertSafeWorkspacePath,
  readSafeWorkspaceFile,
} from './adapters/workspace-path.guard';
import { ScratchLockAdapter } from './adapters/scratch-disk.adapter';
import {
  cleanExtraneousScratchDir,
  isAnyAuxFilename,
  isCorruptableAuxFilename,
  unlinkTargetBuildOutputs,
  walkAndUnlinkMatchingAux,
  writeScratchFileAtomic,
} from './adapters/scratch-aux-cleaner.helper';
import { mapWithConcurrency } from '@/core/utils/concurrency.util';

export interface ProjectManifest {
  version: number;
  files: Record<string, string>;
  lastUpdated: string;
}

export const UNCHANGED_ON_DISK_HASH = Symbol.for(
  'flux.clsi.unchangedOnDiskHash',
);

export interface UnchangedDiskBuffer extends Buffer {
  [UNCHANGED_ON_DISK_HASH]?: string;
}

export function createUnchangedDiskPlaceholder(
  manifestHash: string,
): UnchangedDiskBuffer {
  return Object.assign(Buffer.alloc(0), {
    [UNCHANGED_ON_DISK_HASH]: manifestHash,
  });
}

export function getUnchangedDiskHash(
  content: string | Buffer | undefined,
): string | undefined {
  if (Buffer.isBuffer(content)) {
    const candidate: UnchangedDiskBuffer = content;
    return candidate[UNCHANGED_ON_DISK_HASH];
  }
  return undefined;
}

const MANIFEST_FILENAME = '.clsi-manifest.json';

function parseJsonOrNull<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch (_err) {
    // Corrupted JSON state is treated as cache miss
    return null;
  }
}

export class ClsiRepository {
  constructor(
    private readonly baseScratchDir: string = path.join(
      os.tmpdir(),
      'clsi-scratch',
    ),
    private readonly scratchLock: ScratchLockAdapter = new ScratchLockAdapter(),
  ) {}

  private computeHash(content: string | Buffer): string {
    return crypto.createHash('md5').update(content).digest('hex');
  }

  public getScratchDir(spaceId: string): string {
    const safeProjectId = spaceId.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (safeProjectId !== spaceId) {
      const suffix = crypto
        .createHash('sha256')
        .update(spaceId)
        .digest('hex')
        .slice(0, 8);
      return path.join(this.baseScratchDir, `${safeProjectId}_${suffix}`);
    }
    return path.join(this.baseScratchDir, safeProjectId);
  }

  private async ensureScratch(spaceId: string): Promise<string> {
    const scratchDir = this.getScratchDir(spaceId);
    await fs.mkdir(scratchDir, { recursive: true });
    return scratchDir;
  }

  private async readManifest(scratchDir: string): Promise<ProjectManifest> {
    const manifestPath = path.join(scratchDir, MANIFEST_FILENAME);
    const data = await fs.readFile(manifestPath, 'utf8').catch(() => null);
    const parsed = data ? parseJsonOrNull<ProjectManifest>(data) : null;
    return (
      parsed ?? { version: 1, files: {}, lastUpdated: new Date().toISOString() }
    );
  }

  private async writeManifest(
    scratchDir: string,
    manifest: ProjectManifest,
  ): Promise<void> {
    const manifestPath = path.join(scratchDir, MANIFEST_FILENAME);
    manifest.lastUpdated = new Date().toISOString();
    await writeScratchFileAtomic(
      manifestPath,
      JSON.stringify(manifest, null, 2),
    );
  }

  public async syncFiles(
    spaceId: string,
    files: WorkspaceFile[],
  ): Promise<WorkspaceSyncStats> {
    const scratchDir = await this.ensureScratch(spaceId);
    const manifest = await this.readManifest(scratchDir);

    let written = 0;
    let unchanged = 0;
    let deleted = 0;

    const currentFileKeys = new Set<string>();
    const newManifestFiles: Record<string, string> = {};
    const realScratchBase = await fs.realpath(scratchDir).catch(() => null);

    const syncResults = await mapWithConcurrency(files, 16, async (file) => {
      const sanitizedRelPath = SafePath.sanitizeRelativePath(file.path);
      const targetPath = await assertSafeWorkspacePath(
        scratchDir,
        sanitizedRelPath,
        realScratchBase,
      );
      const cachedHash = manifest.files[sanitizedRelPath];
      const preverifiedHash = getUnchangedDiskHash(file.content);
      if (preverifiedHash && cachedHash === preverifiedHash) {
        return {
          path: sanitizedRelPath,
          hash: preverifiedHash,
          status: 'unchanged' as const,
        };
      }
      if (file.hash && cachedHash === file.hash) {
        const existsOnDisk = await fs.access(targetPath).then(
          () => true,
          () => false,
        );
        if (existsOnDisk) {
          return {
            path: sanitizedRelPath,
            hash: file.hash,
            status: 'unchanged' as const,
          };
        }
      }

      const contentBuffer = Buffer.isBuffer(file.content)
        ? file.content
        : typeof file.content === 'string' && file.content.startsWith('base64:')
          ? Buffer.from(file.content.slice('base64:'.length), 'base64')
          : Buffer.from(file.content, 'utf8');
      const contentHash = file.hash || this.computeHash(contentBuffer);
      const fileExists =
        cachedHash === contentHash &&
        (await fs.access(targetPath).then(
          () => true,
          () => false,
        ));

      if (fileExists) {
        return {
          path: sanitizedRelPath,
          hash: contentHash,
          status: 'unchanged' as const,
        };
      }

      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, contentBuffer);
      return {
        path: sanitizedRelPath,
        hash: contentHash,
        status: 'written' as const,
      };
    });

    for (const r of syncResults) {
      currentFileKeys.add(r.path);
      newManifestFiles[r.path] = r.hash;
      if (r.status === 'unchanged') unchanged++;
      else written++;
    }

    const stalePaths: string[] = [];
    for (const oldRelPath of Object.keys(manifest.files)) {
      if (!currentFileKeys.has(oldRelPath)) {
        const oldFilePath = this.tryResolveSafePath(scratchDir, oldRelPath);
        if (oldFilePath) stalePaths.push(oldFilePath);
      }
    }
    if (stalePaths.length > 0) {
      const unlinkResults = await Promise.all(
        stalePaths.map((oldFilePath) =>
          fs.unlink(oldFilePath).then(
            () => true,
            () => false,
          ),
        ),
      );
      for (const removed of unlinkResults) {
        if (removed) deleted++;
      }
    }

    manifest.files = newManifestFiles;
    await this.writeManifest(scratchDir, manifest);
    return { written, unchanged, deleted };
  }

  private tryResolveSafePath(baseDir: string, relPath: string): string | null {
    try {
      return SafePath.resolveSafePath(baseDir, relPath);
    } catch (_err) {
      // Unsafe paths are rejected without throwing during stale cleanup
      return null;
    }
  }

  public async cleanScratch(spaceId: string): Promise<void> {
    const scratchDir = this.getScratchDir(spaceId);
    const entries = await fs
      .readdir(scratchDir, { withFileTypes: true })
      .catch(() => null);
    if (!entries) return;

    await Promise.allSettled(
      entries
        .filter((entry) => entry.name !== '.project-lock')
        .map((entry) =>
          fs.rm(path.join(scratchDir, entry.name), {
            recursive: true,
            force: true,
          }),
        ),
    );
  }

  public async unlinkStaleTargetOutputs(
    spaceId: string,
    target: CompileTargetKey = CompileTargetKey.from(),
    preserveInputFiles: Iterable<string> = [],
  ): Promise<void> {
    return unlinkTargetBuildOutputs(
      this.getScratchDir(spaceId),
      target,
      preserveInputFiles,
    );
  }

  public async purgeCorruptedAuxFiles(
    spaceId: string,
    preserveInputFiles: Iterable<string> = [],
    target?: CompileTargetKey,
  ): Promise<void> {
    const scratchDir = this.getScratchDir(spaceId);
    const inputSet = new Set(
      Array.from(preserveInputFiles, (f) => SafePath.normalizeRelPath(f)),
    );
    if (target) {
      await unlinkTargetBuildOutputs(scratchDir, target, inputSet);
    }
    await walkAndUnlinkMatchingAux(
      scratchDir,
      '',
      inputSet,
      isCorruptableAuxFilename,
      target,
    );
  }

  public async cleanAuxBuildCache(
    spaceId: string,
    preserveInputFiles: Iterable<string> = [],
    target?: CompileTargetKey,
  ): Promise<void> {
    const scratchDir = this.getScratchDir(spaceId);
    const inputSet = new Set(
      Array.from(preserveInputFiles, (f) => SafePath.normalizeRelPath(f)),
    );
    await walkAndUnlinkMatchingAux(
      scratchDir,
      '',
      inputSet,
      isAnyAuxFilename,
      target,
    );
  }

  public async purgeExtraneousFiles(
    spaceId: string,
    inputFiles: string[],
    target: CompileTargetKey = CompileTargetKey.from(),
  ): Promise<void> {
    const scratchDir = this.getScratchDir(spaceId);
    await unlinkTargetBuildOutputs(scratchDir, target, inputFiles);
    const inputSet = new Set(
      inputFiles.map((f) => SafePath.normalizeRelPath(f)),
    );
    await cleanExtraneousScratchDir(scratchDir, '', inputSet);
  }

  public async listAuxFiles(spaceId: string): Promise<AuxFileInfo[]> {
    const scratchDir = this.getScratchDir(spaceId);
    const entries = await fs
      .readdir(scratchDir, { withFileTypes: true })
      .catch(() => null);
    if (!entries) return [];

    const results: AuxFileInfo[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (!isAnyAuxFilename(lower)) continue;
      const ext = lower.endsWith('.synctex.gz')
        ? '.synctex.gz'
        : path.extname(lower);
      const stat = await fs
        .lstat(path.join(scratchDir, entry.name))
        .catch(() => null);
      if (stat && !stat.isSymbolicLink() && stat.isFile()) {
        results.push({ name: entry.name, size: stat.size, ext });
      }
    }
    return results;
  }

  public async readAuxFile(
    spaceId: string,
    filename: string,
  ): Promise<Buffer | null> {
    if (!isAnyAuxFilename(filename.toLowerCase())) {
      return null;
    }
    return readSafeWorkspaceFile(this.getScratchDir(spaceId), filename);
  }

  public async readBuildState(
    spaceId: string,
    target: CompileTargetKey = CompileTargetKey.from(),
  ): Promise<BuildStateRecord | null> {
    const buildStatePath = path.join(
      this.getScratchDir(spaceId),
      target.buildStateFilename,
    );
    const raw = await fs.readFile(buildStatePath, 'utf8').catch(() => null);
    return raw ? parseJsonOrNull<BuildStateRecord>(raw) : null;
  }

  public async writeBuildState(
    spaceId: string,
    state: BuildStateRecord,
    target: CompileTargetKey = CompileTargetKey.from({
      mainFile: state.mainFile,
      engine: state.engine,
      draft: state.draft,
    }),
  ): Promise<void> {
    const scratchDir = await this.ensureScratch(spaceId).catch(() => null);
    if (!scratchDir) return;
    const buildStatePath = path.join(scratchDir, target.buildStateFilename);
    await writeScratchFileAtomic(buildStatePath, JSON.stringify(state)).catch(
      () => undefined,
    );
  }

  public async writeCachedArtifacts(
    spaceId: string,
    artifacts: CachedCompileArtifacts,
    target: CompileTargetKey = CompileTargetKey.from(),
    signal?: AbortSignal,
  ): Promise<void> {
    const scratchDir = await this.ensureScratch(spaceId).catch(() => null);
    if (!scratchDir) return;

    await this.scratchLock.runWithLock(
      spaceId,
      scratchDir,
      async () => {
        const writes: Promise<unknown>[] = [];
        if (artifacts.pdf) {
          writes.push(
            writeScratchFileAtomic(
              path.join(scratchDir, target.pdfFilename),
              Buffer.from(artifacts.pdf, 'base64'),
            ),
          );
        }
        if (artifacts.synctex) {
          const synctexBuf = Buffer.from(artifacts.synctex, 'base64');
          const isGzip =
            synctexBuf.length >= 2 &&
            synctexBuf[0] === 0x1f &&
            synctexBuf[1] === 0x8b;
          writes.push(
            writeScratchFileAtomic(
              path.join(
                scratchDir,
                isGzip
                  ? target.synctexGzFilename
                  : target.synctexPlainFilename,
              ),
              synctexBuf,
            ),
          );
        }
        if (artifacts.logs) {
          writes.push(
            writeScratchFileAtomic(
              path.join(scratchDir, target.logFilename),
              artifacts.logs,
            ),
          );
        }
        if (writes.length > 0) {
          await Promise.allSettled(writes);
        }
      },
      { signal },
    );
  }
}

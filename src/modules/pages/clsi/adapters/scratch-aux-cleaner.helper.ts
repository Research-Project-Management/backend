/**
 * modules/pages/clsi/adapters/scratch-aux-cleaner.helper.ts
 * Recursive scratch workspace auxiliary purge, stale target output cleanup,
 * and atomic file write primitives used by ClsiRepository.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { SafePath } from '../domain/path.policy';

const AUX_EXTENSIONS = new Set([
  '.pdf', '.aux', '.bbl', '.blg', '.log', '.out', '.toc', '.lof', '.lot',
  '.fls', '.fdb_latexmk', '.synctex', '.synctex.gz', '.nav', '.snm', '.vrb',
  '.idx', '.ind', '.ilg', '.bcf', '.run.xml', '.xdv', '.dvi', '.glg', '.glo',
  '.gls', '.ist',
]);

const CORRUPTABLE_AUX_EXTENSIONS = new Set([
  '.aux', '.toc', '.out', '.lof', '.lot', '.bbl', '.blg', '.bcf',
  '.fdb_latexmk', '.fls', '.nav', '.snm', '.vrb', '.idx', '.ind', '.ilg',
  '.glg', '.glo', '.gls', '.xdv', '.dvi',
]);

export function isCorruptableAuxFilename(lowerName: string): boolean {
  const ext = path.extname(lowerName);
  return (
    CORRUPTABLE_AUX_EXTENSIONS.has(ext) ||
    lowerName.endsWith('.run.xml') ||
    lowerName.endsWith('.synctex(busy)') ||
    lowerName.endsWith('.pdf(busy)')
  );
}

export function isAnyAuxFilename(lowerName: string): boolean {
  const ext = path.extname(lowerName);
  return (
    AUX_EXTENSIONS.has(ext) ||
    lowerName.endsWith('.synctex.gz') ||
    lowerName.endsWith('.run.xml') ||
    lowerName.endsWith('.synctex(busy)') ||
    lowerName.endsWith('.pdf(busy)')
  );
}

export function isPreservedScratchArtifact(
  relPath: string,
  fileName: string,
): boolean {
  const lower = fileName.toLowerCase();
  if (isAnyAuxFilename(lower)) return true;
  if (CompileTargetKey.isInternalStateFile(fileName)) return true;
  const ext = path.extname(lower);
  if (
    fileName.startsWith('output-figure') ||
    ext === '.dpth' ||
    ext === '.md5'
  ) {
    return true;
  }
  if (
    relPath.includes('_minted-') ||
    ext === '.pygstyle' ||
    ext === '.pygtex'
  ) {
    return true;
  }
  return (
    fileName.endsWith('-eps-converted-to.pdf') ||
    relPath.startsWith('cache/') ||
    relPath.startsWith('figure/')
  );
}

export async function writeScratchFileAtomic(
  targetPath: string,
  content: Buffer | string,
): Promise<void> {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomUUID()}`;
  try {
    if (typeof content === 'string') {
      await fs.writeFile(tmpPath, content, 'utf8');
    } else {
      await fs.writeFile(tmpPath, content);
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function unlinkTargetBuildOutputs(
  scratchDir: string,
  target: CompileTargetKey,
  preserveInputFiles: Iterable<string> = [],
): Promise<void> {
  const inputSet = new Set(
    Array.from(preserveInputFiles, (f) => SafePath.normalizeRelPath(f)),
  );
  const mainBase = path.posix.parse(target.mainFile).name;
  const mainRelDir = path.posix.dirname(target.mainFile);
  const job = target.jobname;

  const relCandidates = new Set<string>([
    `${job}.pdf`,
    `${job}.pdf(busy)`,
    `${job}.log`,
    `${job}.stdout`,
    `${job}.stderr`,
    `${job}.synctex`,
    `${job}.synctex.gz`,
    `${job}.synctex(busy)`,
    `${mainBase}.pdf`,
    `${mainBase}.synctex`,
    `${mainBase}.synctex.gz`,
    `${mainBase}.synctex(busy)`,
  ]);

  if (mainRelDir && mainRelDir !== '.') {
    for (const leaf of [
      `${job}.pdf`,
      `${job}.pdf(busy)`,
      `${job}.log`,
      `${job}.synctex`,
      `${job}.synctex.gz`,
      `${job}.synctex(busy)`,
      `${mainBase}.pdf`,
      `${mainBase}.synctex`,
      `${mainBase}.synctex.gz`,
      `${mainBase}.synctex(busy)`,
    ]) {
      relCandidates.add(`${mainRelDir}/${leaf}`);
    }
  }

  await Promise.allSettled(
    Array.from(relCandidates)
      .filter((rel) => !inputSet.has(rel))
      .map((rel) =>
        fs.unlink(path.join(scratchDir, rel)).catch(() => undefined),
      ),
  );
}

export async function walkAndUnlinkMatchingAux(
  baseDir: string,
  relDir: string,
  inputSet: Set<string>,
  predicate: (lowerName: string) => boolean,
  target?: CompileTargetKey,
): Promise<void> {
  const currentDir = relDir ? path.join(baseDir, relDir) : baseDir;
  const entries = await fs
    .readdir(currentDir, { withFileTypes: true })
    .catch(() => null);
  if (!entries) return;

  const tasks: Promise<unknown>[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const entryRelPath = relDir
      ? `${relDir}/${entry.name}`.replace(/\\/g, '/')
      : entry.name.replace(/\\/g, '/');
    const fullPath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      if (entryRelPath === 'cache' || entryRelPath === 'figure') continue;
      tasks.push(
        walkAndUnlinkMatchingAux(
          baseDir,
          entryRelPath,
          inputSet,
          predicate,
          target,
        ),
      );
    } else if (entry.isFile() && !inputSet.has(entryRelPath)) {
      if (
        relDir === '' &&
        target &&
        CompileTargetKey.belongsToOtherTarget(entry.name, target)
      ) {
        continue;
      }
      if (predicate(entry.name.toLowerCase())) {
        tasks.push(fs.unlink(fullPath).catch(() => undefined));
      }
    }
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export async function cleanExtraneousScratchDir(
  baseDir: string,
  relDir: string,
  inputSet: Set<string>,
): Promise<void> {
  const currentDir = relDir ? path.join(baseDir, relDir) : baseDir;
  const entries = await fs
    .readdir(currentDir, { withFileTypes: true })
    .catch(() => null);
  if (!entries) return;

  for (const entry of entries) {
    const entryRelPath = relDir
      ? `${relDir}/${entry.name}`.replace(/\\/g, '/')
      : entry.name.replace(/\\/g, '/');
    const fullPath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      await cleanExtraneousScratchDir(baseDir, entryRelPath, inputSet);
      const remaining = await fs.readdir(fullPath).catch(() => null);
      if (
        remaining &&
        remaining.length === 0 &&
        !entryRelPath.includes('_minted-') &&
        entryRelPath !== 'cache' &&
        entryRelPath !== 'figure'
      ) {
        await fs.rmdir(fullPath).catch(() => undefined);
      }
    } else if (
      entry.isFile() &&
      !inputSet.has(entryRelPath) &&
      !isPreservedScratchArtifact(entryRelPath, entry.name)
    ) {
      await fs.unlink(fullPath).catch(() => undefined);
    }
  }
}

/**
 * modules/pages/clsi/adapters/workspace-path.guard.ts
 * Filesystem adapter enforcing symlink-safe workspace containment on top of pure `SafePath`.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { UnsafePathException } from '../domain/errors';
import { SafePath } from '../domain/path.policy';

/**
 * Asynchronously validates that `relativePath` and all existing ancestor directories
 * resolve within the real physical path of `baseDir` (preventing symlink breakout).
 */
export async function assertSafeWorkspacePath(
  baseDir: string,
  relativePath: string,
  preResolvedBaseDir?: string | null,
): Promise<string> {
  const resolvedTarget = SafePath.resolveSafePath(baseDir, relativePath);
  const resolvedBase = path.resolve(baseDir);

  const realBase =
    preResolvedBaseDir !== undefined
      ? preResolvedBaseDir
      : await fs.realpath(baseDir).catch(() => null);
  if (!realBase) {
    return resolvedTarget;
  }

  const realBaseWithSep = realBase.endsWith(path.sep)
    ? realBase
    : realBase + path.sep;

  const realTarget = await fs.realpath(resolvedTarget).catch(() => null);
  if (realTarget !== null) {
    if (!realTarget.startsWith(realBaseWithSep)) {
      throw new UnsafePathException(
        `Security Violation: Symlink points outside workspace (${relativePath})`,
      );
    }
    return resolvedTarget;
  }

  const targetStat = await fs.lstat(resolvedTarget).catch(() => null);
  if (targetStat?.isSymbolicLink()) {
    throw new UnsafePathException(
      `Security Violation: Dangling symlink detected (${relativePath})`,
    );
  }

  let currentDir = path.dirname(resolvedTarget);
  while (currentDir.length >= resolvedBase.length) {
    const realAncestor = await fs.realpath(currentDir).catch(() => null);
    if (realAncestor !== null) {
      if (
        realAncestor !== realBase &&
        !realAncestor.startsWith(realBaseWithSep)
      ) {
        throw new UnsafePathException(
          `Security Violation: Directory symlink points outside workspace (${relativePath})`,
        );
      }
      break;
    }

    const ancestorStat = await fs.lstat(currentDir).catch(() => null);
    if (ancestorStat?.isSymbolicLink()) {
      throw new UnsafePathException(
        `Security Violation: Dangling directory symlink detected (${relativePath})`,
      );
    }

    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }

  return resolvedTarget;
}

/**
 * Safely reads a regular non-symlink file inside `baseDir`, returning `null` if missing or unsafe.
 */
export async function readSafeWorkspaceFile(
  baseDir: string,
  relativePath: string,
): Promise<Buffer | null> {
  try {
    const safePath = await assertSafeWorkspacePath(baseDir, relativePath);
    const stat = await fs.lstat(safePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return null;
    }
    return await fs.readFile(safePath);
  } catch {
    return null;
  }
}

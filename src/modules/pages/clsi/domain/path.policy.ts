/**
 * modules/pages/clsi/domain/path.policy.ts
 * Pure domain Path Traversal Policy preventing directory traversal, control characters,
 * reserved prototype segments, and prefix collisions. Zero filesystem I/O.
 */

import * as path from 'path';
import { UnsafePathException } from './errors';

export class SafePath {
  public static hasControlChar(str: string): boolean {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if ((code >= 0 && code <= 31) || code === 127) return true;
    }
    return false;
  }

  /**
   * Normalizes a relative path into clean POSIX form without leading `./` or `/`.
   */
  public static normalizeRelPath(rawPath: string): string {
    return (rawPath || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^(\.\/)+/, '')
      .replace(/^\/+/, '')
      .replace(/\/(?:\.\/)+/g, '/')
      .replace(/\/{2,}/g, '/');
  }

  /**
   * Validates that a normalized relative path is safe to pass as a CLI entry file
   * (non-empty, does not start with `-` option flag, no `..`, no control chars).
   */
  public static isSafeCompileEntryPath(cleanRelPath: string): boolean {
    return Boolean(
      cleanRelPath &&
      !cleanRelPath.startsWith('-') &&
      !cleanRelPath.startsWith('/') &&
      !cleanRelPath.includes('..') &&
      !this.hasControlChar(cleanRelPath),
    );
  }

  /**
   * Sanitizes and validates a relative path.
   * Rejects absolute paths, UNC paths, drive letters, null bytes, and traversal beyond root.
   */
  public static sanitizeRelativePath(filePath: string): string {
    if (!filePath || typeof filePath !== 'string') {
      throw new UnsafePathException(
        'Invalid file path: path must be a non-empty string',
      );
    }

    if (filePath.includes('\0')) {
      throw new UnsafePathException('Invalid file path: null byte detected');
    }

    if (this.hasControlChar(filePath)) {
      throw new UnsafePathException(
        'Invalid file path: control character detected',
      );
    }

    if (/^[a-zA-Z]:/.test(filePath) || filePath.startsWith('\\\\')) {
      throw new UnsafePathException(
        `Security Violation: Absolute paths are not allowed (${filePath})`,
      );
    }

    const normalized = path.normalize(filePath).replace(/\\/g, '/');

    if (
      path.isAbsolute(normalized) ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized)
    ) {
      throw new UnsafePathException(
        `Security Violation: Absolute paths are not allowed (${filePath})`,
      );
    }

    if (
      normalized.startsWith('../') ||
      normalized === '..' ||
      normalized.includes('/../')
    ) {
      throw new UnsafePathException(
        `Security Violation: Path traversal detected in ${filePath}`,
      );
    }

    const trimmedNormalized = normalized.replace(/\/+$/, '');
    if (trimmedNormalized === '.' || trimmedNormalized === '') {
      throw new UnsafePathException(
        `Security Violation: Invalid relative file path (${filePath})`,
      );
    }

    const segments = trimmedNormalized.split('/');
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
        throw new UnsafePathException(
          `Security Violation: Reserved prototype segment in file path (${filePath})`,
        );
      }
      if (seg && seg.length > 255) {
        throw new UnsafePathException(
          'Invalid file path: segment exceeds 255 characters',
        );
      }
    }

    return normalized;
  }

  /**
   * Resolves a relative path against baseDir, ensuring strict containment
   * and preventing prefix collisions (e.g. /base vs /base-evil).
   */
  public static resolveSafePath(baseDir: string, relativePath: string): string {
    const sanitized = this.sanitizeRelativePath(relativePath);
    const resolvedBase = path.resolve(baseDir);
    const resolved = path.resolve(resolvedBase, sanitized);

    const baseWithSep = resolvedBase.endsWith(path.sep)
      ? resolvedBase
      : resolvedBase + path.sep;

    if (!resolved.startsWith(baseWithSep)) {
      throw new UnsafePathException(
        `Security Violation: Target path is outside base directory (${relativePath})`,
      );
    }

    return resolved;
  }
}

/**
 * modules/pages/export-import/domain/archive.policy.ts
 * Pure domain archive safety invariants, storage classification, and export profile specs.
 */

import {
  KNOWN_TEXT_EXTENSIONS,
  KNOWN_BINARY_EXTENSIONS,
} from '@/modules/pages/core';
import {
  ArchiveFileLimitExceededException,
  ArchiveSizeExceededException,
  InvalidZipArchiveException,
} from './archive.errors';
import {
  ArchiveTextCodec,
  decodeArchiveTextBuffer,
  type ArchiveTextEncoding,
} from './text-encoding.codec';
import { isBlockedSsrfUrl, isPrivateIpAddress } from './ssrf-url.policy';

export {
  ArchiveTextCodec,
  decodeArchiveTextBuffer,
  isBlockedSsrfUrl,
  isPrivateIpAddress,
  type ArchiveTextEncoding,
};

export type EntryStorageType = 'doc' | 'file';

export const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_UNCOMPRESSED_PROJECT_BYTES = 500 * 1024 * 1024;
export const MAX_PROJECT_ENTRY_COUNT = 10_000;

export const ARXIV_ALLOWED_EXTENSIONS = new Set([
  'tex',
  'ltx',
  'rtex',
  'sty',
  'cls',
  'bst',
  'def',
  'fd',
  'cfg',
  'clo',
  'bbx',
  'cbx',
  'bib',
  'bbl',
  'tikz',
  'pgf',
  'png',
  'jpg',
  'jpeg',
  'pdf',
  'eps',
  'ps',
  'svg',
  'csv',
  'dat',
  'txt',
]);

const ARXIV_FORBIDDEN_AUX_RE =
  /\.(aux|log|out|synctex\.gz|toc|lof|lot|fls|fdb_latexmk)$/i;
const UNSAFE_DRIVE_RE = /^[a-zA-Z]:/;
const UNSAFE_SYS_ROOT_RE =
  /^\/+(etc|var|usr|bin|sbin|proc|sys|dev|root|home|boot|lib)\b/i;

function assertNever(value: never): never {
  throw new Error(`Unhandled export profile spec: ${JSON.stringify(value)}`);
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) return true;
  }
  return false;
}

export function isArxivAllowed(relPath: string): boolean {
  const clean = relPath.trim().toLowerCase();
  const slashIdx = clean.lastIndexOf('/');
  const base = slashIdx === -1 ? clean : clean.slice(slashIdx + 1);
  if (!base || base.charCodeAt(0) === 46 || base.startsWith('__macosx')) {
    return false;
  }
  if (ARXIV_FORBIDDEN_AUX_RE.test(base)) {
    return false;
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return ARXIV_ALLOWED_EXTENSIONS.has(base.slice(dotIdx + 1));
}

export type ExportProfileSpec =
  | { readonly kind: 'arxiv' }
  | { readonly kind: 'standard'; readonly includePdf: boolean };

export interface ExportProfile {
  readonly cleanArxiv: boolean;
  readonly includeBbl: boolean;
  readonly includePdf: boolean;
  shouldInclude(relPath: string): boolean;
  formatArchiveName(projectName?: string): string;
}

export function resolveExportProfile(options?: {
  cleanArxiv?: boolean;
  includePdf?: boolean;
  mode?: string;
}): ExportProfile {
  const spec: ExportProfileSpec =
    Boolean(options?.cleanArxiv) || options?.mode?.toLowerCase() === 'arxiv'
      ? { kind: 'arxiv' }
      : { kind: 'standard', includePdf: Boolean(options?.includePdf) };

  switch (spec.kind) {
    case 'arxiv':
      return {
        cleanArxiv: true,
        includeBbl: true,
        includePdf: false,
        shouldInclude: (relPath) => Boolean(relPath) && isArxivAllowed(relPath),
        formatArchiveName: (projectName) => {
          const base = projectName || 'manuscript';
          return base.startsWith('arxiv-') ? base : `arxiv-${base}`;
        },
      };
    case 'standard':
      return {
        cleanArxiv: false,
        includeBbl: false,
        includePdf: spec.includePdf,
        shouldInclude: (relPath) => Boolean(relPath),
        formatArchiveName: (projectName) => projectName || 'manuscript',
      };
    default:
      return assertNever(spec);
  }
}

export function isUnsafeArchivePath(normalizedPath: string): boolean {
  if (
    !normalizedPath ||
    hasAsciiControlChar(normalizedPath) ||
    normalizedPath.startsWith('//') ||
    UNSAFE_DRIVE_RE.test(normalizedPath) ||
    UNSAFE_SYS_ROOT_RE.test(normalizedPath)
  ) {
    return true;
  }
  const segments = normalizedPath.split('/');
  let meaningfulCount = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (
      seg === '..' ||
      seg === '__proto__' ||
      seg === 'constructor' ||
      seg === 'prototype'
    ) {
      return true;
    }
    if (seg && seg !== '.') {
      meaningfulCount++;
    }
  }
  return meaningfulCount === 0;
}

export function isIgnoredSystemArtifactPath(entryPath: string): boolean {
  return (
    entryPath.startsWith('__MACOSX/') ||
    entryPath.includes('/__MACOSX/') ||
    entryPath.endsWith('.DS_Store') ||
    entryPath.endsWith('/.DS_Store') ||
    entryPath.endsWith('Thumbs.db') ||
    entryPath.endsWith('/Thumbs.db') ||
    entryPath.startsWith('.git/') ||
    entryPath.includes('/.git/')
  );
}

export function classifyEntryStorageType(
  entryPath: string,
  data: Buffer,
  isDirectory: boolean,
): EntryStorageType {
  if (isDirectory) return 'doc';

  const baseName = entryPath.slice(entryPath.lastIndexOf('/') + 1);
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot > 0) {
    const ext = baseName.slice(lastDot).toLowerCase();
    if (KNOWN_BINARY_EXTENSIONS.has(ext)) return 'file';
    if (KNOWN_TEXT_EXTENSIONS.has(ext)) return 'doc';
  }

  if (data.length <= 2 * 1024 * 1024 && ArchiveTextCodec.isTextBuffer(data)) {
    return 'doc';
  }

  return 'file';
}

export function validateExtractedArchiveEntries<
  T extends { sizeBytes: number },
>(entries: T[], maxFiles = 2000): T[] {
  if (entries.length === 0) {
    throw new InvalidZipArchiveException(
      'Provided ZIP archive contains no usable file entries.',
    );
  }
  if (entries.length > maxFiles) {
    throw new ArchiveFileLimitExceededException(maxFiles);
  }

  let totalBytes = 0;
  for (let i = 0; i < entries.length; i++) {
    const size = entries[i]!.sizeBytes;
    if (size > MAX_SINGLE_FILE_BYTES) {
      throw new ArchiveSizeExceededException(size, MAX_SINGLE_FILE_BYTES);
    }
    totalBytes += size;
    if (totalBytes > MAX_UNCOMPRESSED_PROJECT_BYTES) {
      throw new ArchiveSizeExceededException(
        totalBytes,
        MAX_UNCOMPRESSED_PROJECT_BYTES,
      );
    }
  }

  return entries;
}

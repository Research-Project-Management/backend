/**
 * modules/pages/export-import/domain/hydration-planner.domain.ts
 * Pure in-process HydrationPlanner owning wrapper-folder stripping, colliding path dedup,
 * leaf-first folder pruning, root `.tex` candidate scoring, and `\title` extraction.
 * Zero I/O, zero NestJS or Prisma imports.
 */

import * as path from 'node:path';
import type { ArchiveEntryVo, EntryStorageType } from './archive.domain';

const WRAPPER_ROOT_TEX_RE = /\.(tex|ltx|rtex|latex)$/i;

const MIME_MAP: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.eps': 'application/postscript',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function inferArchiveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export function countPosixPathDepth(posixPath: string): number {
  let depth = 0;
  for (let i = 0; i < posixPath.length; i++) {
    if (posixPath.charCodeAt(i) === 47) depth++;
  }
  return depth;
}

export function splitNormalizedDocLines(rawDecodedText: string): string[] {
  return rawDecodedText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');
}

export function extractLatexTitle(rawText: string): string | null {
  const uncommented = rawText
    .replace(/^%.*$/gm, '')
    .replace(/(?<!\\)%.*$/gm, '');
  const headerRe = /\\title\s*(?:\[[^\]]*\])?\s*\{/;
  const match = headerRe.exec(uncommented);
  if (!match) return null;

  const openBraceIdx = match.index + match[0].length - 1;
  let depth = 1;
  let pos = openBraceIdx + 1;
  while (pos < uncommented.length && depth > 0) {
    const ch = uncommented[pos];
    if (ch === '\\') {
      pos += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    pos++;
  }
  if (depth !== 0) return null;

  const inner = uncommented
    .slice(openBraceIdx + 1, pos - 1)
    .replace(/\\(?:thanks|footnote)\s*\{[^{}]*\}/g, ' ');
  const clean = inner
    .replace(/\\([_&%#$])/g, '$1')
    .replace(/\\\\/g, ' ')
    .replace(/\\\s+/g, ' ')
    .replace(/\\[a-zA-Z]+(?:\*|\b)?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || null;
}

export interface PlannedHydrationTask {
  readonly entry: ArchiveEntryVo;
  readonly cleanRelPath: string;
  readonly normalizedPath: string;
  readonly baseName: string;
  readonly storageType: EntryStorageType;
  readonly mimeType: string;
  readonly isCandidateRoot: boolean;
}

export interface HydrationPlanOptions {
  readonly preferredRootDoc?: string;
  readonly defaultTitle?: string;
}

export interface HydrationPlan {
  readonly wrapperPrefix: string | null;
  readonly fileTasks: readonly PlannedHydrationTask[];
  readonly tasksByPath: ReadonlyMap<string, PlannedHydrationTask>;
  readonly requiredDirs: ReadonlySet<string>;
  readonly leafDirs: readonly string[];
  readonly totalFolders: number;
  readonly preferredRootNormalizedPath: string | null;
  readonly candidateRootPath: string | null;
  readonly preExtractedTitle: string | null;
  readonly initialTitle: string;
}

export const HydrationPlanner = {
  detectSingleWrapperFolder(entries: readonly ArchiveEntryVo[]): string | null {
    let hasFile = false;
    let commonTopFolder: string | null = null;
    let hasRootTexInsideWrapper = false;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const clean = entry.path.replace(/^\/+/, '').replace(/\/+$/, '');
      if (!clean) continue;

      const firstSlash = clean.indexOf('/');
      const firstSegment =
        firstSlash === -1 ? clean : clean.slice(0, firstSlash);

      if (commonTopFolder === null) {
        commonTopFolder = firstSegment;
      } else if (commonTopFolder !== firstSegment) {
        return null;
      }

      if (!entry.isDirectory) {
        hasFile = true;
        if (firstSlash === -1) return null;
        const remainder = clean.slice(firstSlash + 1);
        if (!remainder.includes('/') && WRAPPER_ROOT_TEX_RE.test(remainder)) {
          hasRootTexInsideWrapper = true;
        }
      }
    }

    return hasFile && hasRootTexInsideWrapper ? commonTopFolder : null;
  },

  stripWrapperPrefix(
    rawPath: string,
    wrapperPrefix: string | null,
  ): string | null {
    const cleanRelPath = rawPath.replace(/^\/+/, '');
    if (!wrapperPrefix) return cleanRelPath;
    if (cleanRelPath === wrapperPrefix) return null;
    if (cleanRelPath.startsWith(`${wrapperPrefix}/`)) {
      return cleanRelPath.slice(wrapperPrefix.length + 1);
    }
    return cleanRelPath;
  },

  /**
   * Expands every required directory and all of its ancestor directories in O(D_required * depth)
   * so folder pruning can check membership in O(1) without O(D_existing * D_required) scans.
   */
  expandRequiredDirectoryAncestors(
    requiredDirs: ReadonlySet<string>,
  ): Set<string> {
    const requiredDirAndAncestors = new Set<string>();
    for (const req of requiredDirs) {
      requiredDirAndAncestors.add(req);
      let idx = req.lastIndexOf('/');
      while (idx > 0) {
        requiredDirAndAncestors.add(req.slice(0, idx));
        idx = req.lastIndexOf('/', idx - 1);
      }
    }
    return requiredDirAndAncestors;
  },

  /**
   * Prunes any directory in `requiredDirs` that already has a deeper descendant in `requiredDirs`,
   * sorted deepest-first so `mkdirp` runs strictly on leaf directories.
   */
  computeLeafDirectories(requiredDirs: ReadonlySet<string>): string[] {
    const sortedDeepestFirst = Array.from(requiredDirs).sort(
      (a, b) => countPosixPathDepth(b) - countPosixPathDepth(a),
    );
    const covered = new Set<string>();
    const leafDirs: string[] = [];

    for (const dir of sortedDeepestFirst) {
      if (covered.has(dir)) continue;
      leafDirs.push(dir);
      let cur = dir;
      while (cur && cur !== '/' && cur !== '.') {
        covered.add(cur);
        cur = path.posix.dirname(cur);
      }
    }

    return leafDirs;
  },

  plan(
    entries: readonly ArchiveEntryVo[],
    options: HydrationPlanOptions = {},
  ): HydrationPlan {
    const wrapperPrefix = HydrationPlanner.detectSingleWrapperFolder(entries);
    const requiredDirs = new Set<string>();
    const explicitDirs = new Set<string>();
    const rawByPath = new Map<
      string,
      {
        entry: ArchiveEntryVo;
        cleanRelPath: string;
        normalizedPath: string;
        baseName: string;
        storageType: EntryStorageType;
      }
    >();

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const cleanRelPath = HydrationPlanner.stripWrapperPrefix(
        entry.path,
        wrapperPrefix,
      );
      if (!cleanRelPath) continue;

      const normalizedPath = `/${cleanRelPath}`;
      const parentDir = path.posix.dirname(normalizedPath);
      const baseName = path.posix.basename(normalizedPath);
      if (!baseName) continue;

      if (parentDir !== '/' && parentDir !== '.') {
        requiredDirs.add(parentDir);
      }

      if (entry.isDirectory) {
        requiredDirs.add(normalizedPath);
        explicitDirs.add(normalizedPath);
        continue;
      }

      rawByPath.set(normalizedPath, {
        entry,
        cleanRelPath,
        normalizedPath,
        baseName,
        storageType: entry.getStorageType(),
      });
    }

    const cleanPreferred = options.preferredRootDoc
      ? HydrationPlanner.stripWrapperPrefix(
          options.preferredRootDoc,
          wrapperPrefix,
        )
      : null;
    const preferredRootNormalizedPath = cleanPreferred
      ? `/${cleanPreferred}`
      : null;

    const rawList = Array.from(rawByPath.values());
    const candidateRoot = selectCandidateRootTask(
      rawList,
      preferredRootNormalizedPath,
    );
    const candidateRootPath = candidateRoot?.normalizedPath ?? null;
    const preExtractedTitle = candidateRoot
      ? extractLatexTitle(candidateRoot.entry.decodeText())
      : null;
    const initialTitle =
      preExtractedTitle || options.defaultTitle?.trim() || 'Untitled';

    const tasksByPath = new Map<string, PlannedHydrationTask>();
    const fileTasks: PlannedHydrationTask[] = [];
    for (const item of rawList) {
      const planned: PlannedHydrationTask = {
        ...item,
        mimeType: inferArchiveMimeType(item.entry.path),
        isCandidateRoot: item.normalizedPath === candidateRootPath,
      };
      tasksByPath.set(planned.normalizedPath, planned);
      fileTasks.push(planned);
    }

    return {
      wrapperPrefix,
      fileTasks,
      tasksByPath,
      requiredDirs,
      leafDirs: HydrationPlanner.computeLeafDirectories(requiredDirs),
      totalFolders: explicitDirs.size,
      preferredRootNormalizedPath,
      candidateRootPath,
      preExtractedTitle,
      initialTitle,
    };
  },
};

function selectCandidateRootTask<
  T extends {
    entry: ArchiveEntryVo;
    normalizedPath: string;
    baseName: string;
    storageType: EntryStorageType;
  },
>(tasks: readonly T[], preferredRootNormalizedPath: string | null): T | null {
  if (preferredRootNormalizedPath) {
    const exact = tasks.find(
      (t) =>
        t.normalizedPath === preferredRootNormalizedPath &&
        t.storageType === 'doc',
    );
    if (exact) return exact;
  }

  const mainTex = tasks.find(
    (t) =>
      t.normalizedPath.toLowerCase() === '/main.tex' && t.storageType === 'doc',
  );
  if (mainTex) return mainTex;

  const texTasks = tasks.filter(
    (t) => WRAPPER_ROOT_TEX_RE.test(t.baseName) && t.storageType === 'doc',
  );
  for (const candidate of texTasks) {
    if (candidate.entry.decodeText().includes('\\documentclass')) {
      return candidate;
    }
  }
  return texTasks[0] ?? null;
}

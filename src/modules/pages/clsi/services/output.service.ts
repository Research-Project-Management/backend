/**
 * modules/pages/clsi/services/output.service.ts
 * Output artifacts, target-isolated build summaries, auxiliary downloads, and ZIP packaging.
 */

import * as path from 'path';
import * as fs from 'fs/promises';
import { Injectable, NotFoundException } from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { CompilerDiagnostic } from '../domain/ports';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { ClsiRepository } from '../clsi.repository';
import { createZipStream, type ZipEntry } from '@/modules/pages/core';
import { CompileLogParser } from '../domain/log-parser/tex-log.parser';
import { CompilePipelineResult } from './compile.service';
import { ClsiRuntimeAdapter } from '../adapters/clsi-runtime.adapter';
import {
  MAX_PARSE_LOG_BYTES,
  readBoundedLogFile,
} from '../utils/bounded-log.util';

export interface EditorLastBuildSummary {
  status: 'ready' | 'error' | 'uncompiled';
  pdfArtifactUrl: string | null;
  synctexAvailable: boolean;
  lastCompiledAt: string | null;
  diagnostics: CompilerDiagnostic[];
}

export interface ZipDiskEntry {
  fullPath: string;
  relPath: string;
  date?: Date;
}

export function createZipStreamFromDisk(files: ZipDiskEntry[]): Readable {
  const pkEntries: ZipEntry[] = files.map((entry) => ({
    path: entry.relPath,
    date: entry.date,
    getData: async () => {
      const stat = await fs.lstat(entry.fullPath).catch(() => null);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        return null;
      }
      return fs.readFile(entry.fullPath).catch(() => null);
    },
  }));

  return createZipStream(pkEntries);
}

const ARTIFACT_MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.log': 'text/plain; charset=utf-8',
  '.aux': 'text/plain; charset=utf-8',
  '.bbl': 'text/plain; charset=utf-8',
  '.blg': 'text/plain; charset=utf-8',
  '.toc': 'text/plain; charset=utf-8',
  '.lof': 'text/plain; charset=utf-8',
  '.lot': 'text/plain; charset=utf-8',
  '.fls': 'text/plain; charset=utf-8',
  '.fdb_latexmk': 'text/plain; charset=utf-8',
  '.synctex.gz': 'application/gzip',
  '.synctex': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

async function statTargetScratchArtifacts(
  scratchDir: string,
  target: CompileTargetKey,
) {
  const statSafe = (filename: string) =>
    fs.lstat(path.join(scratchDir, filename)).catch(() => null);
  const [pdfStat, logStat, synctexGzStat, synctexStat] = await Promise.all([
    statSafe(target.pdfFilename),
    statSafe(target.logFilename),
    statSafe(target.synctexGzFilename),
    statSafe(target.synctexPlainFilename),
  ]);
  return { pdfStat, logStat, synctexGzStat, synctexStat };
}

function isRegularNonEmptyFile(
  stat: Awaited<ReturnType<typeof fs.lstat>> | null,
): boolean {
  return Boolean(
    stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0,
  );
}

@Injectable()
export class OutputService {
  private readonly logParser = new CompileLogParser();

  constructor(
    private readonly workspace: ClsiRepository,
    private readonly runtime: ClsiRuntimeAdapter,
  ) {}

  public async syncCachedArtifactsToScratch(
    spaceId: string,
    result: CompilePipelineResult,
    target: CompileTargetKey = CompileTargetKey.from(),
    signal?: AbortSignal,
  ): Promise<void> {
    return this.workspace.writeCachedArtifacts(spaceId, result, target, signal);
  }

  public async downloadAuxFile(
    spaceId: string,
    filename: string,
    res: FastifyReply,
    pageId?: string,
  ): Promise<FastifyReply> {
    const scratchId = pageId || spaceId;
    const buffer = await this.runtime.readAuxFile(scratchId, filename, true);
    if (!buffer) {
      throw new NotFoundException(`Artifact file ${filename} not found`);
    }

    const lower = filename.toLowerCase();
    const ext = path.extname(lower);
    const contentType = lower.endsWith('.synctex.gz')
      ? 'application/gzip'
      : ARTIFACT_MIME_TYPES[ext] || 'application/octet-stream';

    res.header(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(filename)}"`,
    );
    res.header('Content-Type', contentType);
    return res.send(buffer);
  }

  public async getLastBuildSummary(
    spaceId: string,
    defaultMainFile = 'main.tex',
    pageId?: string,
  ): Promise<EditorLastBuildSummary> {
    const scratchId = pageId || spaceId;
    const scratchDir = this.workspace.getScratchDir(scratchId);
    const [primaryTarget, draftTarget] =
      CompileTargetKey.candidatesForMainFile(defaultMainFile);

    let activeTarget = primaryTarget;
    let stats = await statTargetScratchArtifacts(scratchDir, primaryTarget);
    if (
      !isRegularNonEmptyFile(stats.pdfStat) &&
      !isRegularNonEmptyFile(stats.logStat)
    ) {
      const draftStats = await statTargetScratchArtifacts(
        scratchDir,
        draftTarget,
      );
      if (
        isRegularNonEmptyFile(draftStats.pdfStat) ||
        isRegularNonEmptyFile(draftStats.logStat)
      ) {
        activeTarget = draftTarget;
        stats = draftStats;
      }
    }

    const { pdfStat, logStat, synctexGzStat, synctexStat } = stats;
    const hasPdf = isRegularNonEmptyFile(pdfStat);
    const hasLog = isRegularNonEmptyFile(logStat);

    if (!hasPdf && !hasLog) {
      return {
        status: 'uncompiled',
        pdfArtifactUrl: null,
        synctexAvailable: false,
        lastCompiledAt: null,
        diagnostics: [],
      };
    }

    const synctexAvailable =
      isRegularNonEmptyFile(synctexGzStat) ||
      isRegularNonEmptyFile(synctexStat);
    const lastCompiledAt =
      (pdfStat?.mtime ?? logStat?.mtime)?.toISOString() ?? null;

    let diagnostics: CompilerDiagnostic[] = [];
    if (hasLog) {
      const boundedLog = await readBoundedLogFile(
        path.join(scratchDir, activeTarget.logFilename),
        MAX_PARSE_LOG_BYTES,
      );
      if (boundedLog?.content) {
        diagnostics = this.logParser
          .parse(boundedLog.content, activeTarget.mainFile)
          .slice(0, 50);
      }
    }

    const pdfArtifactUrl = hasPdf
      ? `/api/v1/pages/clsi/spaces/${encodeURIComponent(spaceId)}/pages/${encodeURIComponent(scratchId)}/artifacts/${encodeURIComponent(activeTarget.pdfFilename)}`
      : null;

    return {
      status: hasPdf ? 'ready' : 'error',
      pdfArtifactUrl,
      synctexAvailable,
      lastCompiledAt,
      diagnostics,
    };
  }

  public async downloadAllArtifactsZip(
    spaceId: string,
    res: FastifyReply,
    pageId?: string,
  ): Promise<void> {
    const scratchId = pageId || spaceId;
    const scratchDir = this.workspace.getScratchDir(scratchId);
    const diskEntries: ZipDiskEntry[] = [];

    const walk = async (currentDir: string, relDir: string) => {
      const dirEntries = await fs
        .readdir(currentDir, { withFileTypes: true })
        .catch(() => null);
      if (!dirEntries) return;

      for (const entry of dirEntries) {
        if (
          CompileTargetKey.isInternalStateFile(entry.name) ||
          entry.isSymbolicLink()
        ) {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(fullPath, relPath);
        } else if (entry.isFile()) {
          const stat = await fs.lstat(fullPath).catch(() => null);
          if (stat && !stat.isSymbolicLink() && stat.isFile()) {
            diskEntries.push({ fullPath, relPath, date: stat.mtime });
          }
        }
      }
    };

    await walk(scratchDir, '');

    if (diskEntries.length === 0) {
      throw new NotFoundException(
        `No output artifacts found for project ${spaceId}`,
      );
    }

    const zipStream = createZipStreamFromDisk(diskEntries);
    res.header(
      'Content-Disposition',
      `attachment; filename="project-${encodeURIComponent(spaceId)}-artifacts.zip"`,
    );
    res.header('Content-Type', 'application/zip');
    return res.send(zipStream);
  }

  public async formatCompileResultForClient(params: {
    result: CompilePipelineResult;
    responseMode?: 'inline' | 'artifact';
    spaceId: string;
    pageId?: string;
    scratchWorkspaceId: string;
    target?: CompileTargetKey;
  }): Promise<CompilePipelineResult> {
    const {
      result,
      responseMode,
      spaceId,
      pageId,
      scratchWorkspaceId,
      target = CompileTargetKey.from(),
    } = params;

    const isAdhoc =
      !spaceId || spaceId.startsWith('adhoc-') || spaceId === 'default';
    const scratchDir = this.workspace.getScratchDir(scratchWorkspaceId);
    const { pdfStat, logStat, synctexGzStat, synctexStat } =
      await statTargetScratchArtifacts(scratchDir, target);

    const basePrefix = !isAdhoc
      ? `/api/v1/pages/clsi/spaces/${encodeURIComponent(spaceId)}/pages/${encodeURIComponent(pageId || scratchWorkspaceId)}/artifacts`
      : undefined;
    const version = Date.now();
    const hasLogOnDisk = isRegularNonEmptyFile(logStat);
    const logArtifactUrl =
      basePrefix &&
      (hasLogOnDisk || Boolean(result.logs && result.logs.length > 0)) &&
      result.outcome !== 'validation-problems' &&
      result.outcome !== 'clsi-unavailable' &&
      result.outcome !== 'terminated'
        ? `${basePrefix}/${encodeURIComponent(target.logFilename)}?v=${version}`
        : undefined;

    const logMeta =
      result.logMeta || logArtifactUrl
        ? {
            sizeBytes:
              result.logMeta?.sizeBytes ??
              (hasLogOnDisk
                ? logStat!.size
                : Buffer.byteLength(result.logs || '', 'utf8')),
            truncated: Boolean(result.logMeta?.truncated),
            ...(logArtifactUrl ? { logArtifactUrl } : {}),
            ...(result.logMeta?.bibLogFiles
              ? { bibLogFiles: result.logMeta.bibLogFiles }
              : {}),
          }
        : undefined;

    const hasPdfOnDisk = isRegularNonEmptyFile(pdfStat);
    const hasSynctexGz = isRegularNonEmptyFile(synctexGzStat);
    const hasSynctexPlain = isRegularNonEmptyFile(synctexStat);
    const pdfArtifactUrl =
      basePrefix && hasPdfOnDisk
        ? `${basePrefix}/${encodeURIComponent(target.pdfFilename)}?v=${version}`
        : undefined;
    const synctexAvailable = Boolean(
      result.synctex || hasSynctexGz || hasSynctexPlain,
    );
    const synctexFilename = hasSynctexGz
      ? target.synctexGzFilename
      : hasSynctexPlain
        ? target.synctexPlainFilename
        : null;
    const synctexArtifactUrl =
      basePrefix && synctexAvailable && synctexFilename
        ? `${basePrefix}/${encodeURIComponent(synctexFilename)}?v=${version}`
        : undefined;

    if (!result.success) {
      return {
        ...result,
        ...(logMeta ? { logMeta } : {}),
        ...(pdfArtifactUrl ? { pdfArtifactUrl } : {}),
        ...(synctexArtifactUrl ? { synctexArtifactUrl } : {}),
        synctexAvailable,
      };
    }

    const pdfSizeBytes = result.pdf
      ? Buffer.byteLength(result.pdf, 'base64')
      : (result.pdfSizeBytes ?? (hasPdfOnDisk ? pdfStat!.size : 0));

    if (isAdhoc || !basePrefix) {
      return {
        ...result,
        ...(logMeta ? { logMeta } : {}),
        synctexAvailable,
        pdfSizeBytes,
      };
    }

    const enriched: CompilePipelineResult = {
      ...result,
      ...(logMeta ? { logMeta } : {}),
      ...(pdfArtifactUrl ? { pdfArtifactUrl } : {}),
      synctexAvailable,
      ...(synctexArtifactUrl ? { synctexArtifactUrl } : {}),
      pdfSizeBytes,
    };

    if (responseMode === 'artifact' && pdfArtifactUrl && hasPdfOnDisk) {
      return {
        ...enriched,
        pdf: '',
        synctex: undefined,
      };
    }

    return enriched;
  }
}

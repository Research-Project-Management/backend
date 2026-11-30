/**
 * modules/pages/clsi/services/clsi-container-io.helper.ts
 * SyncTeX lookup, word-count, and artifact download/ZIP helpers for ClsiContainerService.
 */

import { NotFoundException } from '@nestjs/common';
import { FastifyReply } from 'fastify';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ClsiWordCountDto } from '../dto/compile.dto';
import { ForwardSyncDto, ReverseSyncDto } from '../dto/synctex.dto';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { ClsiRepository } from '../clsi.repository';
import { SynctexParser } from '../domain/synctex.parser';
import { TexWordCounter } from '../domain/word-count.engine';
import { TexcountCliAdapter } from '../adapters/texcount.adapter';
import { createZipStreamFromDisk, ZipDiskEntry } from './output.service';

export async function loadContainerSynctexCandidates(params: {
  workspace: ClsiRepository;
  synctexParser: SynctexParser;
  spaceId: string;
  inlineSynctexBase64?: string;
  mainFile?: string;
  sourceFile?: string;
}): Promise<string[]> {
  const {
    workspace,
    synctexParser,
    spaceId,
    inlineSynctexBase64,
    mainFile,
    sourceFile,
  } = params;

  if (inlineSynctexBase64) {
    const buffer = Buffer.from(inlineSynctexBase64, 'base64');
    const content = await synctexParser.decompress(buffer);
    return content ? [content] : [];
  }

  const names: string[] = [];
  const addTarget = (mf?: string) => {
    if (!mf) return;
    for (const candidate of CompileTargetKey.candidatesForMainFile(mf)) {
      for (const fn of [
        candidate.synctexGzFilename,
        candidate.synctexPlainFilename,
      ]) {
        if (!names.includes(fn)) names.push(fn);
      }
    }
  };
  if (mainFile) {
    addTarget(mainFile);
  } else {
    if (sourceFile?.toLowerCase().endsWith('.tex')) addTarget(sourceFile);
    addTarget('main.tex');
  }

  const out: string[] = [];
  for (const filename of names) {
    const buf = await workspace.readAuxFile(spaceId, filename).catch(() => null);
    if (!buf) continue;
    const content = filename.endsWith('.gz')
      ? await synctexParser.decompress(buf).catch(() => '')
      : buf.toString('utf8');
    if (content) {
      out.push(content);
      if (mainFile) break;
    }
  }
  return out;
}

export async function runContainerForwardSync(
  workspace: ClsiRepository,
  synctexParser: SynctexParser,
  dto: ForwardSyncDto,
) {
  const spaceId = dto.pageId || dto.spaceId || 'default';
  const candidates = await loadContainerSynctexCandidates({
    workspace,
    synctexParser,
    spaceId,
    inlineSynctexBase64: dto.synctex,
    mainFile: dto.mainFile,
    sourceFile: dto.file,
  });
  if (candidates.length === 0) {
    return {
      success: false,
      error:
        'SyncTeX data not available. Compile the document first to generate SyncTeX mapping.',
    };
  }

  const file = dto.file || dto.mainFile || 'main.tex';
  for (const synctexContent of candidates) {
    const point = synctexParser.forwardLookup(
      synctexContent,
      file,
      dto.line,
      dto.column,
    );
    if (point) return { success: true, result: point };
  }

  return {
    success: false,
    error: `No PDF coordinate match found for ${file}:${dto.line}`,
  };
}

export async function runContainerReverseSync(
  workspace: ClsiRepository,
  synctexParser: SynctexParser,
  dto: ReverseSyncDto,
) {
  const spaceId = dto.pageId || dto.spaceId || 'default';
  const candidates = await loadContainerSynctexCandidates({
    workspace,
    synctexParser,
    spaceId,
    inlineSynctexBase64: dto.synctex,
    mainFile: dto.mainFile || 'main.tex',
  });
  if (candidates.length === 0) {
    return {
      success: false,
      error:
        'SyncTeX data not available. Compile the document first to generate SyncTeX mapping.',
    };
  }

  for (const synctexContent of candidates) {
    const point = synctexParser.reverseLookup(
      synctexContent,
      dto.page,
      dto.x,
      dto.y,
    );
    if (point) return { success: true, result: point };
  }

  return {
    success: false,
    error: `No source line match found at Page ${dto.page} (${dto.x}, ${dto.y})`,
  };
}

export async function runContainerWordCount(
  texcountCli: TexcountCliAdapter,
  wordCounter: TexWordCounter,
  dto: ClsiWordCountDto,
) {
  if (dto.files && Object.keys(dto.files).length > 0 && !dto.source) {
    const rootFile = dto.filename || 'main.tex';
    const cliStats = await texcountCli.countFiles({
      files: dto.files,
      rootFile,
      includeBib: dto.includeBib,
    });
    if (cliStats) return { success: true, stats: cliStats };
    return {
      success: true,
      stats: wordCounter.countProject(dto.files, {
        rootFile,
        includeBib: dto.includeBib,
      }),
    };
  }

  if (!dto.source || !dto.source.trim()) {
    return {
      success: true,
      stats: {
        wordsInText: 0,
        wordsInHeaders: 0,
        wordsInCaptions: 0,
        wordsInBibliography: 0,
        headers: 0,
        floats: 0,
        mathInlines: 0,
        mathDisplayed: 0,
        totalWords: 0,
        charactersWithSpaces: 0,
        charactersNoSpaces: 0,
        cjkCharacters: 0,
        readingTimeMinutes: 0,
        sections: [],
        rawOutput: 'Empty document (0 words)',
      },
    };
  }

  const filename = dto.filename || 'document.tex';
  const cliStats = await texcountCli.countFiles({
    files: { [filename]: dto.source },
    rootFile: filename,
    includeBib: dto.includeBib,
  });
  if (cliStats) return { success: true, stats: cliStats };

  return {
    success: true,
    stats: wordCounter.count(dto.source, filename, {
      includeBib: dto.includeBib,
    }),
  };
}

export async function sendContainerAuxFile(
  workspace: ClsiRepository,
  spaceId: string,
  filename: string,
  res: FastifyReply,
) {
  const buffer = await workspace.readAuxFile(spaceId, filename);
  if (!buffer) {
    throw new NotFoundException(`Artifact file ${filename} not found`);
  }

  const lower = filename.toLowerCase();
  const ext = path.extname(lower);
  let contentType = 'application/octet-stream';
  if (lower.endsWith('.synctex.gz')) {
    contentType = 'application/gzip';
  } else if (ext === '.pdf') {
    contentType = 'application/pdf';
  } else if (
    [
      '.log', '.aux', '.bbl', '.blg', '.toc', '.lof', '.lot',
      '.fls', '.fdb_latexmk', '.synctex',
    ].includes(ext)
  ) {
    contentType = 'text/plain; charset=utf-8';
  }

  res.header(
    'Content-Disposition',
    `attachment; filename="${encodeURIComponent(filename)}"`,
  );
  res.header('Content-Type', contentType);
  return res.send(buffer);
}

export async function sendContainerArtifactsZip(
  workspace: ClsiRepository,
  spaceId: string,
  res: FastifyReply,
) {
  const scratchDir = workspace.getScratchDir(spaceId);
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

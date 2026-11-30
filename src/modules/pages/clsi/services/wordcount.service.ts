/**
 * modules/pages/clsi/services/wordcount.service.ts
 * Multi-file TeX word count service (TeXcount) with `{ textOnly: true }` hydration
 * and per-document LRU caching keyed by immutable planned `docToken`s.
 */

import { Injectable, Optional } from '@nestjs/common';
import { ClsiWordCountDto } from '../dto/compile.dto';
import { WordCountStats } from '../domain/ports';
import { BoundedLruCache } from '../domain/lru-cache';
import { TexWordCounter } from '../domain/word-count.engine';
import { RemoteClsiClientAdapter } from '../adapters/remote-clsi.adapter';
import { TexcountCliAdapter } from '../adapters/texcount.adapter';
import { ClsiRuntimeAdapter } from '../adapters/clsi-runtime.adapter';
import { CompileSourceService } from './compile-source.service';
import {
  TC_INCBIB_DIRECTIVE_RE,
  type WordCountResult,
  computeIncrementalProjectWordCount,
} from './wordcount-incremental.helper';

@Injectable()
export class WordCountService {
  private static readonly MAX_CACHED_FILE_COUNTS = 2000;
  private readonly wordCounter = new TexWordCounter();
  private readonly fileCountCache = new BoundedLruCache<
    string,
    WordCountResult
  >(WordCountService.MAX_CACHED_FILE_COUNTS);

  constructor(
    private readonly compileSource: CompileSourceService,
    @Optional() private readonly remoteClient?: RemoteClsiClientAdapter,
    @Optional() private readonly texcountCli?: TexcountCliAdapter,
    @Optional() private readonly runtime?: ClsiRuntimeAdapter,
  ) {}

  private async readCompiledBblFromScratch(
    scratchTargetId: string,
    rootFile: string,
  ): Promise<string | null> {
    if (!this.runtime || !scratchTargetId || scratchTargetId === 'default') {
      return null;
    }
    const rootBbl =
      rootFile.replace(/^\/+/, '').replace(/\.tex$/i, '') + '.bbl';
    const candidates = Array.from(new Set(['output.bbl', rootBbl]));
    for (const candidate of candidates) {
      const buf = await this.runtime
        .readAuxFile(scratchTargetId, candidate, false)
        .catch(() => null);
      if (buf && buf.length > 0) {
        const text = buf.toString('utf8');
        if (text.trim().length > 0) return text;
      }
    }
    return null;
  }

  private async attachScratchBblIfNeeded(
    stringFiles: Record<string, string>,
    rootFile: string,
    scratchTargetId: string,
    includeBibOption?: boolean,
  ): Promise<void> {
    if (includeBibOption === false) return;
    if (Object.keys(stringFiles).some((fp) => fp.toLowerCase().endsWith('.bbl'))) {
      return;
    }
    const hasIncBibDirective = Object.entries(stringFiles).some(
      ([fp, content]) =>
        fp.toLowerCase().endsWith('.tex') && TC_INCBIB_DIRECTIVE_RE.test(content),
    );
    if (includeBibOption !== true && !hasIncBibDirective) return;

    const bblText = await this.readCompiledBblFromScratch(
      scratchTargetId,
      rootFile,
    );
    if (bblText) {
      const rootBbl =
        rootFile.replace(/^\/+/, '').replace(/\.tex$/i, '') + '.bbl';
      stringFiles[rootBbl] = bblText;
    }
  }

  public async count(
    dto: ClsiWordCountDto,
    authorizedSpaceId?: string,
  ): Promise<{
    success: boolean;
    stats?: WordCountStats;
    error?: string;
  }> {
    const { spaceId: resolvedSpaceId, pageId: resolvedPageId } =
      await this.compileSource.resolvePageCompileContext(
        dto,
        authorizedSpaceId,
      );
    const spaceId =
      resolvedSpaceId && resolvedSpaceId !== 'default'
        ? resolvedSpaceId
        : undefined;
    const targetPageId = resolvedPageId ?? dto.pageId;
    const scratchTargetId = targetPageId || spaceId || 'default';

    if (
      (dto.files && Object.keys(dto.files).length > 0) ||
      (spaceId && spaceId !== 'default' && !dto.source)
    ) {
      let stringFiles: Record<string, string> = {};
      let rootFile = dto.filename || 'main.tex';

      if (spaceId && spaceId !== 'default') {
        try {
          const plan = await this.compileSource.planFiles(
            spaceId,
            { spaceId, pageId: targetPageId, files: dto.files },
            targetPageId,
          );
          rootFile = plan.mainFile || rootFile;

          const needsFullHydration =
            Boolean(this.remoteClient?.isEnabled()) ||
            Boolean(this.texcountCli) ||
            !(plan.files instanceof Map);

          if (!needsFullHydration && plan.files.size > 0) {
            const { stats } = await computeIncrementalProjectWordCount({
              compileSource: this.compileSource,
              wordCounter: this.wordCounter,
              fileCountCache: this.fileCountCache,
              readCompiledBblFromScratch: (id, rf) =>
                this.readCompiledBblFromScratch(id, rf),
              spaceId,
              plan,
              scratchTargetId,
              rootFile,
              includeBibOption: dto.includeBib,
            });
            if (dto.source && dto.source.trim().length > 0) {
              const singleStats = this.wordCounter.count(
                dto.source,
                dto.filename || rootFile,
                { includeBib: dto.includeBib },
              );
              return {
                success: true,
                stats: { ...singleStats, perFileStats: stats.perFileStats },
              };
            }
            return { success: true, stats };
          }

          const hydrated = await this.compileSource.hydrateFiles(
            spaceId,
            plan,
            scratchTargetId,
            { textOnly: true },
          );
          for (const [filePath, val] of Object.entries(hydrated)) {
            if (typeof val === 'string') stringFiles[filePath] = val;
          }
        } catch {
          if (dto.files) stringFiles = { ...dto.files };
        }
      } else if (dto.files) {
        stringFiles = { ...dto.files };
      }

      await this.attachScratchBblIfNeeded(
        stringFiles,
        rootFile,
        scratchTargetId,
        dto.includeBib,
      );

      if (
        this.remoteClient?.isEnabled() &&
        Object.keys(stringFiles).length > 0
      ) {
        const remoteRes = await this.remoteClient.tryRemoteWordCount(
          {
            files: stringFiles,
            filename: rootFile,
            includeBib: dto.includeBib,
          },
          scratchTargetId,
        );
        if (remoteRes?.success && remoteRes.stats) {
          if (dto.source && dto.source.trim().length > 0) {
            const singleRemote = await this.remoteClient.tryRemoteWordCount(
              {
                source: dto.source,
                filename: dto.filename || rootFile,
                includeBib: dto.includeBib,
              },
              scratchTargetId,
            );
            if (singleRemote?.success && singleRemote.stats) {
              return {
                success: true,
                stats: {
                  ...singleRemote.stats,
                  perFileStats: remoteRes.stats.perFileStats,
                },
              };
            }
          } else {
            return remoteRes;
          }
        }
      }

      const cliStats =
        this.texcountCli && Object.keys(stringFiles).length > 0
          ? await this.texcountCli
              .countFiles({
                files: stringFiles,
                rootFile,
                includeBib: dto.includeBib,
              })
              .catch(() => null)
          : null;

      const stats =
        cliStats ??
        this.wordCounter.countProject(stringFiles, {
          rootFile,
          includeBib: dto.includeBib,
        });

      if (dto.source && dto.source.trim().length > 0) {
        const singleStats = this.wordCounter.count(
          dto.source,
          dto.filename || rootFile,
          { includeBib: dto.includeBib },
        );
        return {
          success: true,
          stats: { ...singleStats, perFileStats: stats.perFileStats },
        };
      }

      return { success: true, stats };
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

    let stats: WordCountStats | null = null;
    if (this.remoteClient?.isEnabled()) {
      const remoteSingle = await this.remoteClient.tryRemoteWordCount(
        {
          source: dto.source,
          filename: dto.filename || 'document.tex',
          includeBib: dto.includeBib,
        },
        scratchTargetId,
      );
      if (remoteSingle?.success && remoteSingle.stats) {
        stats = remoteSingle.stats;
      }
    }
    if (!stats) {
      stats = this.wordCounter.count(
        dto.source,
        dto.filename || 'document.tex',
        { includeBib: dto.includeBib },
      );
    }

    const isSelectionScope =
      (dto.filename || '').toLowerCase() === 'selection.tex';
    const hasSourceIncBib = TC_INCBIB_DIRECTIVE_RE.test(dto.source);
    const effectiveSingleIncludeBib =
      dto.includeBib !== undefined ? dto.includeBib : hasSourceIncBib;

    let hydratedProjectFiles: Record<string, string> | null = null;
    let projectMainFile = dto.filename || 'main.tex';

    if (spaceId && spaceId !== 'default') {
      try {
        const plan = await this.compileSource.planFiles(
          spaceId,
          { spaceId, pageId: targetPageId, files: dto.files },
          targetPageId,
        );
        projectMainFile = plan.mainFile || projectMainFile;

        if (plan.files instanceof Map && plan.files.size > 0) {
          const activeCleanPath = (dto.filename || projectMainFile).replace(
            /^\/+/,
            '',
          );
          const incremental = await computeIncrementalProjectWordCount({
            compileSource: this.compileSource,
            wordCounter: this.wordCounter,
            fileCountCache: this.fileCountCache,
            readCompiledBblFromScratch: (id, rf) =>
              this.readCompiledBblFromScratch(id, rf),
            spaceId,
            plan,
            scratchTargetId,
            rootFile: projectMainFile,
            includeBibOption: dto.includeBib,
            ...(!isSelectionScope
              ? {
                  activeOverride: {
                    cleanPath: activeCleanPath,
                    source: dto.source,
                    stats,
                  },
                }
              : {}),
          });
          stats.perFileStats = incremental.stats.perFileStats;
          hydratedProjectFiles = incremental.hydratedFiles;
        } else {
          const hydrated = await this.compileSource.hydrateFiles(
            spaceId,
            plan,
            scratchTargetId,
            { textOnly: true },
          );
          const stringFiles: Record<string, string> = {};
          for (const [filePath, val] of Object.entries(hydrated)) {
            if (typeof val === 'string') stringFiles[filePath] = val;
          }
          if (Object.keys(stringFiles).length > 0) {
            await this.attachScratchBblIfNeeded(
              stringFiles,
              projectMainFile,
              scratchTargetId,
              dto.includeBib,
            );
            hydratedProjectFiles = stringFiles;
            const projectStats = this.wordCounter.countProject(stringFiles, {
              rootFile: projectMainFile,
              includeBib: dto.includeBib,
            });
            stats.perFileStats = projectStats.perFileStats;
          }
        }
      } catch {
        hydratedProjectFiles = null;
      }
    }

    if (
      !isSelectionScope &&
      effectiveSingleIncludeBib &&
      (stats.wordsInBibliography ?? 0) === 0
    ) {
      let bblSource = await this.readCompiledBblFromScratch(
        scratchTargetId,
        projectMainFile,
      );
      if (!bblSource && hydratedProjectFiles) {
        const existingBbl = Object.entries(hydratedProjectFiles).find(([fp]) =>
          fp.toLowerCase().endsWith('.bbl'),
        )?.[1];
        if (existingBbl) {
          bblSource = existingBbl;
        } else {
          const bibSources = Object.entries(hydratedProjectFiles)
            .filter(([fp]) => fp.toLowerCase().endsWith('.bib'))
            .map(([, content]) => content);
          if (bibSources.length > 0) {
            bblSource = TexWordCounter.synthesizeBblFromBibSources(
              [dto.source],
              bibSources,
            );
          }
        }
      }
      if (bblSource) {
        const bibStats = this.wordCounter.count(bblSource, 'output.bbl', {
          includeBib: true,
        });
        const extraBibWords = bibStats.wordsInBibliography ?? 0;
        if (extraBibWords > 0) {
          stats = {
            ...stats,
            wordsInBibliography: extraBibWords,
            totalWords: stats.totalWords + extraBibWords,
            charactersWithSpaces:
              stats.charactersWithSpaces + bibStats.charactersWithSpaces,
            charactersNoSpaces:
              stats.charactersNoSpaces + bibStats.charactersNoSpaces,
            cjkCharacters:
              (stats.cjkCharacters ?? 0) + (bibStats.cjkCharacters ?? 0),
          };
        }
      }
    }

    return { success: true, stats };
  }
}

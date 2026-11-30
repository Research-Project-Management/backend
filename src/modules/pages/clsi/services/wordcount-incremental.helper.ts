/**
 * modules/pages/clsi/services/wordcount-incremental.helper.ts
 * Incremental O(B_active + F) multi-file TeX word-count aggregator backed by
 * `BoundedLruCache<string, WordCountResult>` keyed by immutable planned `docToken`s.
 */

import {
  WordCountFileStats,
  WordCountSection,
  WordCountStats,
} from '../domain/ports';
import { BoundedLruCache } from '../domain/lru-cache';
import { type FileSource, type PlannedFileSet } from '../domain/file-set.planner';
import { TexWordCounter } from '../domain/word-count.engine';
import {
  accumulateWordCountStats,
  createEmptyProjectWordCountStats,
  formatProjectWordCountOutput,
} from '../domain/word-count-formatter';
import { CompileSourceService } from './compile-source.service';

export interface WordCountResult {
  statsNoBib: WordCountStats;
  statsWithBib?: WordCountStats;
  hasTcIncbib: boolean;
}

export const TC_INCBIB_DIRECTIVE_RE = /^\s*%+\s*TC:\s*incbib\b/im;

function toPerFileStatEntry(
  cleanName: string,
  fs: WordCountStats,
): WordCountFileStats {
  return {
    id: cleanName,
    title: cleanName.split('/').pop() || cleanName,
    path: cleanName,
    words: fs.totalWords,
    wordsInText: fs.wordsInText,
    wordsInHeaders: fs.wordsInHeaders,
    wordsInCaptions: fs.wordsInCaptions,
    wordsInBibliography: fs.wordsInBibliography ?? 0,
    headers: fs.headers,
    floats: fs.floats,
    math: fs.mathInlines + fs.mathDisplayed,
    mathInlines: fs.mathInlines,
    mathDisplayed: fs.mathDisplayed,
  };
}

function getOrComputeCachedTexStats(
  fileCountCache: BoundedLruCache<string, WordCountResult>,
  wordCounter: TexWordCounter,
  cacheKey: string,
  cleanName: string,
  content: string,
  includeBib: boolean,
): WordCountStats {
  let entry = fileCountCache.get(cacheKey);
  if (!entry) {
    const hasTcIncbib = TC_INCBIB_DIRECTIVE_RE.test(content);
    const statsNoBib = wordCounter.count(content, cleanName, {
      includeBib: false,
    });
    entry = { statsNoBib, hasTcIncbib };
    if (includeBib) {
      entry.statsWithBib =
        (statsNoBib.wordsInBibliography ?? 0) > 0
          ? wordCounter.count(content, cleanName, { includeBib: true })
          : statsNoBib;
    }
    fileCountCache.set(cacheKey, entry);
    return includeBib ? entry.statsWithBib! : entry.statsNoBib;
  }

  if (includeBib) {
    if (!entry.statsWithBib) {
      entry.statsWithBib =
        (entry.statsNoBib.wordsInBibliography ?? 0) > 0
          ? wordCounter.count(content, cleanName, { includeBib: true })
          : entry.statsNoBib;
    }
    return entry.statsWithBib;
  }
  return entry.statsNoBib;
}

export async function computeIncrementalProjectWordCount(params: {
  compileSource: CompileSourceService;
  wordCounter: TexWordCounter;
  fileCountCache: BoundedLruCache<string, WordCountResult>;
  readCompiledBblFromScratch: (
    scratchTargetId: string,
    rootFile: string,
  ) => Promise<string | null>;
  spaceId: string;
  plan: PlannedFileSet;
  scratchTargetId: string;
  rootFile: string;
  includeBibOption?: boolean;
  activeOverride?: { cleanPath: string; source: string; stats: WordCountStats };
}): Promise<{
  stats: WordCountStats;
  hydratedFiles: Record<string, string> | null;
}> {
  const {
    compileSource,
    wordCounter,
    fileCountCache,
    readCompiledBblFromScratch,
    spaceId,
    plan,
    scratchTargetId,
    rootFile,
    includeBibOption,
    activeOverride,
  } = params;

  const missMap = new Map<string, FileSource>();
  let hasBibFiles = false;
  for (const [fp, src] of plan.files.entries()) {
    const clean = fp.replace(/^\/+/, '');
    const lower = clean.toLowerCase();
    if (lower.endsWith('.bib')) {
      hasBibFiles = true;
      continue;
    }
    if (!lower.endsWith('.tex') && !lower.endsWith('.bbl')) continue;
    if (activeOverride && clean === activeOverride.cleanPath) continue;

    const cached = fileCountCache.get(`${src.token}\u0000${clean}`);
    if (
      !cached ||
      (includeBibOption === true && !cached.statsWithBib) ||
      lower.endsWith('.bbl')
    ) {
      missMap.set(fp, src);
    }
  }

  const hydratedStrings: Record<string, string> = {};
  if (missMap.size > 0) {
    const missPlan: PlannedFileSet = { ...plan, files: missMap };
    const hydrated = await compileSource.hydrateFiles(
      spaceId,
      missPlan,
      scratchTargetId,
      { textOnly: true },
    );
    for (const [fp, val] of Object.entries(hydrated)) {
      if (typeof val === 'string') hydratedStrings[fp] = val;
    }
  }

  let anyHasTcIncbib = Boolean(
    activeOverride && TC_INCBIB_DIRECTIVE_RE.test(activeOverride.source),
  );
  if (includeBibOption === undefined && !anyHasTcIncbib) {
    for (const [fp, src] of plan.files.entries()) {
      const clean = fp.replace(/^\/+/, '');
      if (!clean.toLowerCase().endsWith('.tex')) continue;
      if (activeOverride && clean === activeOverride.cleanPath) continue;
      const cached = fileCountCache.get(`${src.token}\u0000${clean}`);
      if (cached?.hasTcIncbib || (hydratedStrings[fp] && TC_INCBIB_DIRECTIVE_RE.test(hydratedStrings[fp]))) {
        anyHasTcIncbib = true;
        break;
      }
    }
  }

  const includeBib =
    includeBibOption !== undefined ? includeBibOption : anyHasTcIncbib;
  const acc = createEmptyProjectWordCountStats('');
  const sections: WordCountSection[] = [];
  const perFileStats: WordCountFileStats[] = [];

  for (const [fp, src] of plan.files.entries()) {
    const cleanName = fp.replace(/^\/+/, '');
    const lower = cleanName.toLowerCase();
    if (lower.endsWith('.bbl')) {
      if (!includeBib) continue;
      accumulateWordCountStats(
        acc,
        wordCounter.count(hydratedStrings[fp] ?? '', cleanName, { includeBib: true }),
      );
      continue;
    }
    if (!lower.endsWith('.tex')) continue;

    let fs: WordCountStats;
    if (activeOverride && cleanName === activeOverride.cleanPath) {
      fs = activeOverride.stats;
    } else {
      const key = `${src.token}\u0000${cleanName}`;
      const cached = fileCountCache.get(key);
      fs =
        cached && (!includeBib || cached.statsWithBib)
          ? includeBib
            ? cached.statsWithBib!
            : cached.statsNoBib
          : getOrComputeCachedTexStats(
              fileCountCache,
              wordCounter,
              key,
              cleanName,
              hydratedStrings[fp] ?? '',
              includeBib,
            );
    }

    accumulateWordCountStats(acc, fs);
    if (fs.sections?.length) sections.push(...fs.sections);
    perFileStats.push(toPerFileStatEntry(cleanName, fs));
  }

  let fullHydratedFiles: Record<string, string> | null = null;
  if (includeBib && (acc.wordsInBibliography ?? 0) === 0) {
    const scratchBbl = await readCompiledBblFromScratch(
      scratchTargetId,
      rootFile,
    );
    if (scratchBbl) {
      accumulateWordCountStats(
        acc,
        wordCounter.count(scratchBbl, 'output.bbl', { includeBib: true }),
      );
    } else if (hasBibFiles) {
      const allHydrated = await compileSource.hydrateFiles(
        spaceId,
        plan,
        scratchTargetId,
        { textOnly: true },
      );
      fullHydratedFiles = {};
      for (const [fp, val] of Object.entries(allHydrated)) {
        if (typeof val === 'string') fullHydratedFiles[fp] = val;
      }
      const bibs = Object.entries(fullHydratedFiles)
        .filter(([fp]) => fp.toLowerCase().endsWith('.bib'))
        .map(([, c]) => c);
      const texs = Object.entries(fullHydratedFiles)
        .filter(([fp]) => fp.toLowerCase().endsWith('.tex'))
        .map(([fp, c]) =>
          activeOverride && fp.replace(/^\/+/, '') === activeOverride.cleanPath
            ? activeOverride.source
            : c,
        );
      const synthesized = TexWordCounter.synthesizeBblFromBibSources(texs, bibs);
      if (synthesized) {
        accumulateWordCountStats(
          acc,
          wordCounter.count(synthesized, 'references.bbl', { includeBib: true }),
        );
      }
    }
  }

  const bibWords = acc.wordsInBibliography ?? 0;
  const totalWords =
    acc.wordsInText +
    acc.wordsInHeaders +
    acc.wordsInCaptions +
    (includeBib ? bibWords : 0);

  return {
    stats: {
      ...acc,
      wordsInBibliography: bibWords,
      totalWords,
      readingTimeMinutes:
        totalWords > 0 ? Math.max(1, Math.ceil(totalWords / 200)) : 0,
      sections,
      perFileStats,
      rawOutput: formatProjectWordCountOutput({
        rootFile,
        wordsInText: acc.wordsInText,
        wordsInHeaders: acc.wordsInHeaders,
        wordsInCaptions: acc.wordsInCaptions,
        wordsInBibliography: bibWords,
        headers: acc.headers,
        floats: acc.floats,
        mathInlines: acc.mathInlines,
        mathDisplayed: acc.mathDisplayed,
        perFileStats,
      }),
    },
    hydratedFiles: fullHydratedFiles,
  };
}

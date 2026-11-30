/**
 * modules/pages/clsi/domain/word-count-formatter.ts
 * Pure formatter generating TeXcount-compatible summary reports and zero-word baselines.
 */

import type {
  WordCountFileStats,
  WordCountSection,
  WordCountStats,
} from './ports';

export function accumulateWordCountStats(
  acc: WordCountStats,
  delta: WordCountStats,
): void {
  acc.wordsInText += delta.wordsInText;
  acc.wordsInHeaders += delta.wordsInHeaders;
  acc.wordsInCaptions += delta.wordsInCaptions;
  acc.wordsInBibliography =
    (acc.wordsInBibliography ?? 0) + (delta.wordsInBibliography ?? 0);
  acc.headers += delta.headers;
  acc.floats += delta.floats;
  acc.mathInlines += delta.mathInlines;
  acc.mathDisplayed += delta.mathDisplayed;
  acc.charactersWithSpaces += delta.charactersWithSpaces;
  acc.charactersNoSpaces += delta.charactersNoSpaces;
  acc.cjkCharacters = (acc.cjkCharacters ?? 0) + (delta.cjkCharacters ?? 0);
}

export function createEmptyProjectWordCountStats(
  rawOutput = 'Empty project (0 words)',
): WordCountStats {
  return {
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
    perFileStats: [],
    rawOutput,
  };
}

export function formatSingleFileWordCountOutput(params: {
  filename: string;
  wordsInText: number;
  wordsInHeaders: number;
  wordsInCaptions: number;
  wordsInBibliography: number;
  headers: number;
  floats: number;
  mathInlines: number;
  mathDisplayed: number;
  sections: readonly WordCountSection[];
}): string {
  const {
    filename,
    wordsInText,
    wordsInHeaders,
    wordsInCaptions,
    wordsInBibliography,
    headers,
    floats,
    mathInlines,
    mathDisplayed,
    sections,
  } = params;

  const lines = [
    `File: ${filename || 'document.tex'}`,
    'Encoding: utf8',
    `Words in text: ${wordsInText}`,
    `Words in headers: ${wordsInHeaders}`,
    `Words outside text (captions, etc.): ${wordsInCaptions}`,
  ];
  if (wordsInBibliography > 0) {
    lines.push(`Words in bibliography: ${wordsInBibliography}`);
  }
  lines.push(
    `Number of headers: ${headers}`,
    `Number of floats/tables/figures: ${floats}`,
    `Number of math inlines: ${mathInlines}`,
    `Number of math displayed: ${mathDisplayed}`,
    'Subcounts:',
    '  text+headers+captions (#headers/#floats/#inlines/#displayed)',
    `  ${wordsInText}+${wordsInHeaders}+${wordsInCaptions} (${headers}/${floats}/${mathInlines}/${mathDisplayed}) _top_`,
  );
  for (const sec of sections) {
    lines.push(`  ${sec.words} ${sec.level}: ${sec.title}`);
  }
  return lines.join('\n');
}

export function formatProjectWordCountOutput(params: {
  rootFile: string;
  wordsInText: number;
  wordsInHeaders: number;
  wordsInCaptions: number;
  wordsInBibliography: number;
  headers: number;
  floats: number;
  mathInlines: number;
  mathDisplayed: number;
  perFileStats: readonly WordCountFileStats[];
}): string {
  const {
    rootFile,
    wordsInText,
    wordsInHeaders,
    wordsInCaptions,
    wordsInBibliography,
    headers,
    floats,
    mathInlines,
    mathDisplayed,
    perFileStats,
  } = params;

  const lines = [
    `Project: ${rootFile || 'main.tex'} (${perFileStats.length} files)`,
    'Encoding: utf8',
    `Words in text: ${wordsInText}`,
    `Words in headers: ${wordsInHeaders}`,
    `Words outside text (captions, etc.): ${wordsInCaptions}`,
  ];
  if (wordsInBibliography > 0) {
    lines.push(`Words in bibliography: ${wordsInBibliography}`);
  }
  lines.push(
    `Number of headers: ${headers}`,
    `Number of floats/tables/figures: ${floats}`,
    `Number of math inlines: ${mathInlines}`,
    `Number of math displayed: ${mathDisplayed}`,
    'Subcounts:',
    '  text+headers+captions (#headers/#floats/#inlines/#displayed)',
    `  ${wordsInText}+${wordsInHeaders}+${wordsInCaptions} (${headers}/${floats}/${mathInlines}/${mathDisplayed}) _total_`,
  );
  for (const pf of perFileStats) {
    lines.push(
      `  ${pf.wordsInText}+${pf.wordsInHeaders}+${pf.wordsInCaptions} (${pf.headers}/${pf.floats}/${pf.mathInlines}/${pf.mathDisplayed}) File: ${pf.path}`,
    );
  }
  return lines.join('\n');
}

/**
 * modules/pages/clsi/domain/word-count.engine.ts
 * Pure in-process academic word and structural element counter following texcount rules.
 * Uses a single O(N) preprocessor pass + single O(N) partitioned body analysis pass.
 */

import { WordCountFileStats, WordCountSection, WordCountStats } from './ports';
import {
  type BibliographySourceKind,
  extractBibliographyWordsFromSource,
  synthesizeBblFromBibSources,
} from './word-count-bib.helper';
import {
  accumulateWordCountStats,
  createEmptyProjectWordCountStats,
  formatProjectWordCountOutput,
  formatSingleFileWordCountOutput,
} from './word-count-formatter';

const CJK_REGEX = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/g;
const HEADING_LINE_REGEX =
  /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?:\[[^\]]*\])?\{([^}]*)\}/;
const TITLE_BLOCK_REGEX = /\\(?:title)\*?\s*(?:\[[^\]]*\]\s*)*\{/g;
const HEADER_BLOCK_REGEX =
  /\\(?:title|part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]*\]\s*)*\{/g;
const CAPTION_BLOCK_REGEX =
  /\\(?:caption|footnote|abstract)\*?\s*(?:\[[^\]]*\]\s*)*\{/g;
const OPAQUE_ENV_OPEN_REGEX =
  /\\begin\{(abstract|tikzpicture|lstlisting|minted|verbatim|tabular|tabularx|longtable)\*?\}/;
const BEGIN_DOC_REGEX = /\\begin\{document\}/;
const END_DOC_REGEX = /\\end\{document\}/;
const MAKETITLE_REGEX = /\\maketitle\b/;

const NESTED_PRIMITIVE_IFS = new Set([
  'iffalse',
  'iftrue',
  'ifx',
  'ifnum',
  'ifdim',
  'ifmmode',
  'ifcat',
  'ifodd',
  'ifcase',
  'ifeof',
  'ifvoid',
  'ifhbox',
  'ifvbox',
]);
const isAsciiLetter = (c: number) =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

function skipVerbCommand(text: string, cmdEnd: number): number {
  const len = text.length;
  let p = cmdEnd < len && text.charCodeAt(cmdEnd) === 42 ? cmdEnd + 1 : cmdEnd;
  if (p < len) {
    const delim = text.charCodeAt(p);
    if (delim !== 10 && delim !== 32 && delim !== 9 && !isAsciiLetter(delim)) {
      p++;
      while (
        p < len &&
        text.charCodeAt(p) !== delim &&
        text.charCodeAt(p) !== 10
      )
        p++;
      if (p < len && text.charCodeAt(p) === delim) p++;
    }
  }
  return p;
}

function applyConditionalMacro(
  cmd: string,
  condStack: Array<{ active: boolean }>,
): boolean {
  if (cmd === 'iffalse') {
    condStack.push({ active: false });
    return true;
  }
  if (
    cmd === 'iftrue' ||
    (condStack.length > 0 && NESTED_PRIMITIVE_IFS.has(cmd))
  ) {
    const parent =
      condStack.length === 0 || condStack[condStack.length - 1]!.active;
    condStack.push({ active: parent });
    return true;
  }
  if (condStack.length > 0 && cmd === 'else') {
    const top = condStack[condStack.length - 1]!;
    const parent =
      condStack.length <= 1 || condStack[condStack.length - 2]!.active;
    top.active = parent && !top.active;
    return true;
  }
  if (condStack.length > 0 && cmd === 'fi') {
    condStack.pop();
    return true;
  }
  return false;
}

export function preprocessTexSource(rawSource: string): {
  cleanedText: string;
  cleanedLines: string[];
  hasTcIncbib: boolean;
} {
  const text = (rawSource || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const len = text.length;
  const out: string[] = [];
  const condStack: Array<{ active: boolean }> = [];
  let inTcIgnore = false;
  let hasTcIncbib = false;
  let isLineStart = true;
  let prevCmd = '';
  let copyStart = 0;

  const isActive = () =>
    !inTcIgnore &&
    (condStack.length === 0 || condStack[condStack.length - 1]!.active);
  const flush = (endIdx: number) => {
    if (copyStart !== -1 && endIdx > copyStart)
      out.push(text.slice(copyStart, endIdx));
    copyStart = -1;
  };
  const sync = (nextIdx: number) => {
    copyStart = isActive() ? nextIdx : -1;
  };

  let i = 0;
  while (i < len) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      prevCmd = '';
      isLineStart = true;
      if (copyStart === -1) out.push('\n');
      i++;
    } else if (code === 37) {
      flush(i);
      const nl = text.indexOf('\n', i + 1);
      const end = nl === -1 ? len : nl;
      const comment = text.slice(i, end);
      if (/^%+\s*TC:\s*ignore\b/i.test(comment)) inTcIgnore = true;
      else if (/^%+\s*TC:\s*endignore\b/i.test(comment)) inTcIgnore = false;
      else if (
        !inTcIgnore &&
        isLineStart &&
        /^%+\s*TC:\s*incbib\b/i.test(comment)
      )
        hasTcIncbib = true;
      prevCmd = '';
      i = end;
      sync(i);
    } else if (code === 92) {
      isLineStart = false;
      if (i + 1 >= len) {
        i++;
        continue;
      }
      const nextCode = text.charCodeAt(i + 1);
      if (!isAsciiLetter(nextCode)) {
        if (nextCode === 10) i++;
        else {
          prevCmd = '';
          i += 2;
        }
        continue;
      }
      let cmdEnd = i + 2;
      while (cmdEnd < len && isAsciiLetter(text.charCodeAt(cmdEnd))) cmdEnd++;
      const cmd = text.slice(i + 1, cmdEnd);

      if (!inTcIgnore && cmd === 'verb') {
        flush(i);
        i = skipVerbCommand(text, cmdEnd);
        if (isActive()) out.push(' ');
        prevCmd = '';
        sync(i);
      } else if (!inTcIgnore && cmd === 'newif') {
        prevCmd = 'newif';
        i = cmdEnd;
      } else if (
        !inTcIgnore &&
        prevCmd !== 'newif' &&
        (cmd === 'iffalse' || cmd === 'iftrue' || condStack.length > 0)
      ) {
        const prevTopActive =
          condStack.length > 0 ? condStack[condStack.length - 1]!.active : true;
        if (applyConditionalMacro(cmd, condStack)) {
          if (copyStart !== -1 && i > copyStart && prevTopActive)
            out.push(text.slice(copyStart, i));
          copyStart = -1;
          if (cmd !== 'iffalse' && isActive()) out.push(' ');
          prevCmd = '';
          i = cmdEnd;
          sync(i);
        } else {
          prevCmd = cmd;
          i = cmdEnd;
        }
      } else {
        prevCmd = cmd;
        i = cmdEnd;
      }
    } else {
      if (code !== 32 && code !== 9) {
        isLineStart = false;
        prevCmd = '';
      }
      i++;
    }
  }

  flush(len);
  const cleanedText = out.join('');
  return { cleanedText, cleanedLines: cleanedText.split('\n'), hasTcIncbib };
}

interface BodyChunkAnalysis {
  wordsInText: number;
  wordsInHeaders: number;
  wordsInCaptions: number;
  headers: number;
  floats: number;
  mathInlines: number;
  mathDisplayed: number;
  visibleSegments: string[];
}

function countNewlinesBefore(str: string, endIdx: number): number {
  let count = 0;
  let pos = 0;
  while (pos < endIdx) {
    const nl = str.indexOf('\n', pos);
    if (nl === -1 || nl >= endIdx) break;
    count++;
    pos = nl + 1;
  }
  return count;
}

export class TexWordCounter {
  public static synthesizeBblFromBibSources(
    texSources: string[],
    bibSources: string[],
  ): string {
    return synthesizeBblFromBibSources(texSources, bibSources);
  }

  private countCjk(text: string): number {
    return text.match(CJK_REGEX)?.length ?? 0;
  }

  private stripVisibleMarkup(text: string): string {
    return text
      .replace(/\\verb\*?([^a-zA-Z\s])[\s\S]*?\1/g, ' ')
      .replace(/\$(?:\\\$|[^$])+\$|\\\([\s\S]*?\\\)/g, ' ')
      .replace(/\\['`^"~.=uvHckbd](?:\{([a-zA-Z])\}|([a-zA-Z]))/g, '$1$2')
      .replace(
        /\\(?:oe|OE|ae|AE|aa|AA|o|O|l|L|ss)(?:\{\}|\s+(?=[a-zA-Z])|(?![a-zA-Z]))/g,
        'a',
      )
      .replace(
        /\\(?:cite[a-zA-Z]*|newcite|shortcite|parencite|textcite|footcite|nocite|ref|eqref|pageref|autoref|nameref|cref|Cref|label|url)\*?(?:\[[^\]]*\])*\{[^}]*\}/g,
        ' ',
      )
      .replace(/\\[a-zA-Z]+\*?/g, ' ')
      .replace(/[{}]/g, ' ');
  }

  private countWords(text: string): number {
    const withoutMarkup = this.stripVisibleMarkup(text);
    const cjkCount = this.countCjk(withoutMarkup);
    const cleaned = withoutMarkup
      .replace(CJK_REGEX, ' ')
      .trim()
      .replace(/[^\w\s-]/g, ' ');
    return cleaned.split(/\s+/).filter(Boolean).length + cjkCount;
  }

  private extractBalancedBlocks(
    input: string,
    regex: RegExp,
    onMatch: (c: string) => void,
  ): string {
    regex.lastIndex = 0;
    let result = '';
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(input)) !== null) {
      const openIdx = match.index + match[0].length - 1;
      let depth = 1;
      let i = openIdx + 1;
      while (i < input.length && depth > 0) {
        if (input[i] === '\\') {
          i += 2;
          continue;
        }
        if (input[i] === '{') depth++;
        else if (input[i] === '}') depth--;
        i++;
      }
      result += `${input.slice(lastIdx, match.index)} `;
      if (depth === 0) {
        onMatch(input.slice(openIdx + 1, i - 1));
        lastIdx = i;
        regex.lastIndex = i;
      } else {
        onMatch(input.slice(openIdx + 1));
        lastIdx = input.length;
        break;
      }
    }
    return lastIdx === 0 ? input : result + input.slice(lastIdx);
  }

  private analyzeBodyChunk(chunkText: string): BodyChunkAnalysis {
    let processed = chunkText;
    let floats = 0;
    processed = processed.replace(
      /\\begin\{(?:figure|table|algorithm|table\*|figure\*)\*?\}(?:\[[^\]]*\])?/g,
      () => {
        floats++;
        return ' ';
      },
    );

    let headers = 0,
      wordsInHeaders = 0,
      wordsInCaptions = 0,
      mathDisplayed = 0,
      mathInlines = 0;
    const visibleSegments: string[] = [];
    const recordHeader = (title: string) => {
      headers++;
      wordsInHeaders += this.countWords(title);
      visibleSegments.push(this.stripVisibleMarkup(title));
    };
    processed = this.extractBalancedBlocks(
      processed,
      HEADER_BLOCK_REGEX,
      recordHeader,
    );

    const recordCaption = (text: string) => {
      wordsInCaptions += this.countWords(text);
      visibleSegments.push(this.stripVisibleMarkup(text));
    };
    processed = processed.replace(
      /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/g,
      (_f, b: string) => {
        recordCaption(b);
        return ' ';
      },
    );
    processed = this.extractBalancedBlocks(
      processed,
      CAPTION_BLOCK_REGEX,
      recordCaption,
    );
    processed = processed.replace(
      /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\begin\{(?:equation|align|gather|multline|flalign|alignat|eqnarray)\*?\}[\s\S]*?\\end\{(?:equation|align|gather|multline|flalign|alignat|eqnarray)\*?\}/g,
      () => {
        mathDisplayed++;
        return ' ';
      },
    );
    processed = processed.replace(
      /\$(?:\\\$|[^$])+\$|\\\([\s\S]*?\\\)/g,
      () => {
        mathInlines++;
        return ' ';
      },
    );

    processed = processed
      .replace(
        /\\begin\{(?:tikzpicture|lstlisting|minted|verbatim|tabular|tabularx|longtable)\*?\}[\s\S]*?\\end\{(?:tikzpicture|lstlisting|minted|verbatim|tabular|tabularx|longtable)\*?\}/g,
        ' ',
      )
      .replace(
        /\\begin\{[^}]+\}(?:\[[^\]]*\])?(?:\{[^}]*\})*|\\end\{[^}]+\}/g,
        ' ',
      )
      .replace(/\\(?:documentclass|usepackage)(?:\[[^\]]*\])?\{[^}]+\}/g, ' ')
      .replace(
        /\\(?:includegraphics|cite[a-zA-Z]*|newcite|shortcite|parencite|textcite|footcite|nocite|ref|eqref|pageref|autoref|nameref|cref|Cref|label|input|include|subfile|bibliography|bibliographystyle|addbibresource|url|pagestyle|thispagestyle|centering|maketitle|vspace|hspace|setlength|addtolength|newcommand|renewcommand|def)\*?(?:\[[^\]]*\])*(?:\{[^}]*\})?/g,
        ' ',
      )
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\\[a-zA-Z]+\*?/g, ' ')
      .replace(/[{}]/g, ' ');

    const wordsInText = this.countWords(processed);
    visibleSegments.push(this.stripVisibleMarkup(processed));
    return {
      wordsInText,
      wordsInHeaders,
      wordsInCaptions,
      headers,
      floats,
      mathInlines,
      mathDisplayed,
      visibleSegments,
    };
  }

  private countSinglePass(
    cleanedText: string,
    filename: string,
    includeBib: boolean,
    withSections: boolean,
  ): WordCountStats {
    const sourceKind: BibliographySourceKind = filename
      .toLowerCase()
      .endsWith('.bbl')
      ? 'bbl'
      : 'tex';
    let processed = cleanedText;
    let bodyLineOffset = 0;
    const preambleTitles: string[] = [];

    const docStart = BEGIN_DOC_REGEX.exec(processed);
    if (docStart) {
      const cutIdx = docStart.index + docStart[0].length;
      bodyLineOffset = countNewlinesBefore(processed, cutIdx);
      const preamble = processed.slice(0, docStart.index);
      processed = processed.slice(cutIdx);
      if (MAKETITLE_REGEX.test(processed)) {
        this.extractBalancedBlocks(preamble, TITLE_BLOCK_REGEX, (t) =>
          preambleTitles.push(t),
        );
      }
    }
    const docEnd = END_DOC_REGEX.exec(processed);
    if (docEnd) processed = processed.slice(0, docEnd.index);

    const bibResult = extractBibliographyWordsFromSource(
      processed,
      sourceKind,
      (t) => this.countWords(t),
      (t) => this.stripVisibleMarkup(t),
    );
    const bodyWithoutBib = bibResult.cleaned;
    const wordsInBibliography = bibResult.wordsInBibliography;

    let headers = 0,
      wordsInHeaders = 0,
      wordsInCaptions = 0,
      wordsInText = 0,
      floats = 0,
      mathInlines = 0,
      mathDisplayed = 0;
    const visibleSegments: string[] = [];
    const sections: WordCountSection[] = [];

    for (const title of preambleTitles) {
      headers++;
      wordsInHeaders += this.countWords(title);
      visibleSegments.push(this.stripVisibleMarkup(title));
    }

    const mergeChunk = (c: BodyChunkAnalysis) => {
      wordsInText += c.wordsInText;
      wordsInHeaders += c.wordsInHeaders;
      wordsInCaptions += c.wordsInCaptions;
      headers += c.headers;
      floats += c.floats;
      mathInlines += c.mathInlines;
      mathDisplayed += c.mathDisplayed;
      visibleSegments.push(...c.visibleSegments);
    };

    if (!withSections || sourceKind === 'bbl') {
      mergeChunk(this.analyzeBodyChunk(bodyWithoutBib));
    } else {
      const bodyLines = bodyWithoutBib.split('\n');
      const headings: Array<{
        title: string;
        level: string;
        line: number;
        startIdx: number;
      }> = [];
      let opaqueEnv: string | null = null;
      for (let idx = 0; idx < bodyLines.length; idx++) {
        const ln = bodyLines[idx] ?? '';
        if (opaqueEnv) {
          if (ln.includes(`\\end{${opaqueEnv}`)) opaqueEnv = null;
          continue;
        }
        const envMatch = OPAQUE_ENV_OPEN_REGEX.exec(ln);
        if (envMatch?.[1] && !ln.includes(`\\end{${envMatch[1]}`)) {
          opaqueEnv = envMatch[1];
          continue;
        }
        const m = HEADING_LINE_REGEX.exec(ln);
        if (!m) continue;
        const level = m[1]!;
        const raw = m[2]!
          .replace(/\\[a-zA-Z]+\*?\{([^}]*)\}/g, '$1')
          .replace(/\\[a-zA-Z]+\*?/g, '')
          .replace(/[{}]/g, '')
          .trim();
        headings.push({
          title: raw || `Untitled ${level}`,
          level,
          line: bodyLineOffset + idx + 1,
          startIdx: idx,
        });
      }

      if (headings.length === 0) {
        mergeChunk(this.analyzeBodyChunk(bodyWithoutBib));
      } else {
        if (headings[0]!.startIdx > 0) {
          mergeChunk(
            this.analyzeBodyChunk(
              bodyLines.slice(0, headings[0]!.startIdx).join('\n'),
            ),
          );
        }
        for (let i = 0; i < headings.length; i++) {
          const sec = headings[i]!;
          const nextIdx =
            i + 1 < headings.length
              ? headings[i + 1]!.startIdx
              : bodyLines.length;
          const secChunk = this.analyzeBodyChunk(
            bodyLines.slice(sec.startIdx, nextIdx).join('\n'),
          );
          mergeChunk(secChunk);
          sections.push({
            title: sec.title,
            level: sec.level,
            line: sec.line,
            words:
              secChunk.wordsInText +
              secChunk.wordsInHeaders +
              secChunk.wordsInCaptions,
          });
        }
      }
    }

    const totalWords =
      wordsInText +
      wordsInHeaders +
      wordsInCaptions +
      (includeBib ? wordsInBibliography : 0);
    if (includeBib && bibResult.bibVisibleText)
      visibleSegments.push(bibResult.bibVisibleText);
    const normalizedVisible = visibleSegments
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      wordsInText,
      wordsInHeaders,
      wordsInCaptions,
      wordsInBibliography,
      headers,
      floats,
      mathInlines,
      mathDisplayed,
      totalWords,
      charactersWithSpaces: normalizedVisible.length,
      charactersNoSpaces: normalizedVisible.replace(/\s/g, '').length,
      cjkCharacters: this.countCjk(normalizedVisible),
      readingTimeMinutes:
        totalWords > 0 ? Math.max(1, Math.ceil(totalWords / 200)) : 0,
      sections,
      rawOutput: formatSingleFileWordCountOutput({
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
      }),
    };
  }

  private countInternal(
    source: string,
    filename: string,
    includeBibOpt?: boolean,
    withSections = true,
  ): WordCountStats {
    const pre = preprocessTexSource(source || '');
    const includeBib =
      includeBibOpt !== undefined ? includeBibOpt : pre.hasTcIncbib;
    return this.countSinglePass(
      pre.cleanedText,
      filename,
      includeBib,
      withSections,
    );
  }

  public count(
    source: string,
    filename = 'document.tex',
    options?: { includeBib?: boolean },
  ): WordCountStats {
    return this.countInternal(source, filename, options?.includeBib, true);
  }

  public countProject(
    files: Record<string, string>,
    options?: { rootFile?: string; includeBib?: boolean },
  ): WordCountStats {
    const entries = Object.entries(files).filter(
      ([fp, c]) => typeof c === 'string' && /\.(?:tex|bbl)$/i.test(fp),
    );
    if (entries.length === 0) return createEmptyProjectWordCountStats();

    const cleanRoot = (options?.rootFile || 'main.tex').replace(/^\/+/, '');
    const rootEntry =
      entries.find(([fp]) => fp.replace(/^\/+/, '') === cleanRoot) ??
      entries.find(([fp]) => fp.toLowerCase().endsWith('.tex'));
    const hasIncBib = Boolean(
      rootEntry?.[1]?.match(/^\s*%+\s*TC:\s*incbib\b/im) ||
      entries.some(
        ([fp, t]) =>
          fp.toLowerCase().endsWith('.tex') &&
          /^\s*%+\s*TC:\s*incbib\b/im.test(t),
      ),
    );
    const includeBib =
      options?.includeBib !== undefined ? options.includeBib : hasIncBib;

    const acc = createEmptyProjectWordCountStats('');
    const sections: WordCountSection[] = [];
    const perFileStats: WordCountFileStats[] = [];

    for (const [filePath, content] of entries) {
      const cleanName = filePath.replace(/^\/+/, '');
      const isBbl = cleanName.toLowerCase().endsWith('.bbl');
      if (isBbl && !includeBib) continue;
      const fs = this.countInternal(content, cleanName, includeBib, !isBbl);
      accumulateWordCountStats(acc, fs);
      if (isBbl) continue;
      if (fs.sections?.length) sections.push(...fs.sections);
      perFileStats.push({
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
      });
    }

    if (includeBib && (acc.wordsInBibliography ?? 0) === 0) {
      const bibs = Object.entries(files)
        .filter(
          ([fp, c]) =>
            typeof c === 'string' && fp.toLowerCase().endsWith('.bib'),
        )
        .map(([, c]) => c);
      if (bibs.length > 0) {
        const texs = entries
          .filter(([fp]) => fp.toLowerCase().endsWith('.tex'))
          .map(([, c]) => c);
        const synthesized = synthesizeBblFromBibSources(texs, bibs);
        if (synthesized)
          accumulateWordCountStats(
            acc,
            this.countInternal(synthesized, 'references.bbl', true, false),
          );
      }
    }

    const bibWords = acc.wordsInBibliography ?? 0;
    const totalWords =
      acc.wordsInText +
      acc.wordsInHeaders +
      acc.wordsInCaptions +
      (includeBib ? bibWords : 0);
    return {
      ...acc,
      wordsInBibliography: bibWords,
      totalWords,
      readingTimeMinutes:
        totalWords > 0 ? Math.max(1, Math.ceil(totalWords / 200)) : 0,
      sections,
      perFileStats,
      rawOutput: formatProjectWordCountOutput({
        rootFile: options?.rootFile || 'main.tex',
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
    };
  }
}

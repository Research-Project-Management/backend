/**
 * modules/pages/clsi/domain/word-count-bib.helper.ts
 * Pure helper to synthesize a minimal `.bbl` bibliography from `.tex` citations and `.bib` sources
 * and extract bibliography word counts with an explicit `sourceKind: 'tex' | 'bbl'` discriminator.
 */

export type BibliographySourceKind = 'tex' | 'bbl';

const CITE_COMMAND_REGEX =
  /\\(?:cite[a-zA-Z]*|newcite|shortcite|parencite|textcite|footcite|autocite|fullcite|nocite)\*?(?:\[[^\]]*\])*\{([^}]*)\}/g;

const PROSE_FIELDS = [
  'author',
  'editor',
  'title',
  'booktitle',
  'journal',
  'journaltitle',
  'publisher',
  'institution',
  'school',
  'note',
] as const;

const PROSE_FIELD_REGEXES: readonly RegExp[] = PROSE_FIELDS.map(
  (fieldName) => new RegExp(`\\b${fieldName}\\s*=\\s*`, 'i'),
);
const ENTRY_START_REGEX = /@([a-zA-Z]+)\s*\{\s*([^,\s{}]+)\s*,/g;
const BIBER_DETECT_REGEX = /\\entry\{[^}]*\}\{[^}]*\}/;
const BIBER_ENTRY_REGEX =
  /\\entry\{[^}]*\}\{[^}]*\}\{[^}]*\}([\s\S]*?)\\endentry/g;
const BIBER_AUTHOR_REGEX = /\\name\{author\}/;
const BIBER_NAME_REGEX =
  /\\name\{(author|editor|labelname)\}\{\d+\}\{[^}]*\}\{([\s\S]*?)\n\s*\}/g;
const BIBER_FIELD_REGEX =
  /\\field\{(title|subtitle|booktitle|journaltitle|maintitle|series|note)\}\{([^}]*)\}/g;
const BIBER_LIST_REGEX =
  /\\list\{(publisher|institution|organization|location)\}\{\d+\}\{([\s\S]*?)\n\s*\}/g;
const BIB_ENV_REGEX =
  /\\begin\{thebibliography\}(?:\{[^}]*\})?([\s\S]*?)\\end\{thebibliography\}/g;
const BIBITEM_DETECT_REGEX = /\\bibitem\b/;
const BIBITEM_STRIP_REGEX = /\\bibitem(?:\[[^\]]*\])?\{[^}]*\}/g;
const NEWBLOCK_STRIP_REGEX = /\\newblock\b/g;
const BARE_VALUE_REGEX = /^([^,\r\n}]+)/;

export function synthesizeBblFromBibSources(
  texSources: string[],
  bibSources: string[],
): string {
  const validBibs = bibSources.filter(
    (b) => typeof b === 'string' && b.trim().length > 0,
  );
  if (validBibs.length === 0) return '';

  let hasNociteAll = false;
  const citedKeys = new Set<string>();

  for (const rawTex of texSources) {
    const uncommented = (rawTex || '')
      .replace(/^%.*$/gm, '')
      .replace(/(?<!\\)%.*$/gm, '');
    let m: RegExpExecArray | null;
    CITE_COMMAND_REGEX.lastIndex = 0;
    while ((m = CITE_COMMAND_REGEX.exec(uncommented)) !== null) {
      const keysRaw = m[1] || '';
      for (const k of keysRaw.split(',')) {
        const trimmed = k.trim();
        if (!trimmed) continue;
        if (trimmed === '*') {
          hasNociteAll = true;
        } else {
          citedKeys.add(trimmed);
        }
      }
    }
  }

  const citedLower = new Set(Array.from(citedKeys, (k) => k.toLowerCase()));
  const filterByCitations = !hasNociteAll && citedKeys.size > 0;

  const bblItems: string[] = [];
  const seenKeys = new Set<string>();

  for (const bib of validBibs) {
    let match: RegExpExecArray | null;
    ENTRY_START_REGEX.lastIndex = 0;
    while ((match = ENTRY_START_REGEX.exec(bib)) !== null) {
      const entryType = (match[1] || '').toLowerCase();
      const entryKey = (match[2] || '').trim();
      const openBraceIdx = bib.indexOf('{', match.index);
      if (openBraceIdx === -1) continue;

      let depth = 1;
      let pos = openBraceIdx + 1;
      while (pos < bib.length && depth > 0) {
        if (bib[pos] === '\\') {
          pos += 2;
          continue;
        }
        if (bib[pos] === '{') depth++;
        else if (bib[pos] === '}') depth--;
        pos++;
      }
      ENTRY_START_REGEX.lastIndex = pos;

      if (
        entryType === 'comment' ||
        entryType === 'preamble' ||
        entryType === 'string' ||
        !entryKey ||
        seenKeys.has(entryKey)
      ) {
        continue;
      }
      if (
        filterByCitations &&
        !citedKeys.has(entryKey) &&
        !citedLower.has(entryKey.toLowerCase())
      ) {
        continue;
      }

      const bodyStart = match.index + match[0].length;
      const body = bib.slice(bodyStart, Math.max(bodyStart, pos - 1));
      const fieldParts = extractBibEntryProseFields(body);

      if (fieldParts.length > 0) {
        seenKeys.add(entryKey);
        bblItems.push(`\\bibitem{${entryKey}} ${fieldParts.join('. ')}.`);
      }
    }
  }

  if (bblItems.length === 0) return '';
  return `\\begin{thebibliography}{99}\n${bblItems.join('\n')}\n\\end{thebibliography}\n`;
}

/**
 * Extracts prose text segments from BibLaTeX / Biber `.bbl` `\entry{...}...\endentry` blocks
 * without double-counting `\name{labelname}` when `\name{author}` is present.
 */
export function extractBiberBblEntryProse(source: string): string[] {
  if (!source || !BIBER_DETECT_REGEX.test(source)) {
    return [];
  }
  const segments: string[] = [];
  BIBER_ENTRY_REGEX.lastIndex = 0;
  let entryMatch: RegExpExecArray | null;

  while ((entryMatch = BIBER_ENTRY_REGEX.exec(source)) !== null) {
    const entryBody = entryMatch[1] || '';
    const entryParts: string[] = [];
    const hasAuthor = BIBER_AUTHOR_REGEX.test(entryBody);
    BIBER_NAME_REGEX.lastIndex = 0;
    let nm: RegExpExecArray | null;
    while ((nm = BIBER_NAME_REGEX.exec(entryBody)) !== null) {
      if (nm[1] === 'labelname' && hasAuthor) continue;
      entryParts.push(
        (nm[2] || '')
          .replace(/\{[A-Za-z]\\bibinitperiod[^}]*\}/g, ' ')
          .replace(/\\bibinit\w+/g, ' '),
      );
    }

    BIBER_FIELD_REGEX.lastIndex = 0;
    let fm: RegExpExecArray | null;
    while ((fm = BIBER_FIELD_REGEX.exec(entryBody)) !== null) {
      if (fm[2]) entryParts.push(fm[2]);
    }

    BIBER_LIST_REGEX.lastIndex = 0;
    let lm: RegExpExecArray | null;
    while ((lm = BIBER_LIST_REGEX.exec(entryBody)) !== null) {
      if (lm[2]) entryParts.push(lm[2]);
    }

    const combined = entryParts.join(' ').trim();
    if (combined) segments.push(combined);
  }

  return segments;
}

/**
 * Extracts bibliography prose words while strictly discriminating `.tex` vs `.bbl` sources:
 * - Both `'tex'` and `'bbl'` extract explicit `\begin{thebibliography}...\end{thebibliography}` environments.
 * - Only `'bbl'` treats bare `\bibitem` lists or Biber `\entry...\endentry` blocks as a whole-file bibliography,
 *   ensuring a stray `\bibitem` inside a `.tex` document never wipes body prose.
 */
export function extractBibliographyWordsFromSource(
  input: string,
  sourceKind: BibliographySourceKind,
  countWords: (text: string) => number,
  stripVisibleMarkup: (text: string) => string,
): {
  cleaned: string;
  wordsInBibliography: number;
  bibVisibleText: string;
} {
  let wordsInBibliography = 0;
  const bibSegments: string[] = [];
  const cleaned = input.replace(BIB_ENV_REGEX, (_full, body: string) => {
    const strippedBib = body
      .replace(BIBITEM_STRIP_REGEX, ' ')
      .replace(NEWBLOCK_STRIP_REGEX, ' ');
    wordsInBibliography += countWords(strippedBib);
    bibSegments.push(stripVisibleMarkup(strippedBib));
    return ' ';
  });

  if (sourceKind === 'bbl' && wordsInBibliography === 0) {
    if (BIBITEM_DETECT_REGEX.test(cleaned)) {
      const strippedBbl = cleaned
        .replace(BIBITEM_STRIP_REGEX, ' ')
        .replace(NEWBLOCK_STRIP_REGEX, ' ');
      wordsInBibliography += countWords(strippedBbl);
      bibSegments.push(stripVisibleMarkup(strippedBbl));
      return {
        cleaned: ' ',
        wordsInBibliography,
        bibVisibleText: bibSegments.join(' '),
      };
    }

    const biberEntries = extractBiberBblEntryProse(cleaned);
    if (biberEntries.length > 0) {
      for (const entryText of biberEntries) {
        wordsInBibliography += countWords(entryText);
        bibSegments.push(stripVisibleMarkup(entryText));
      }
      return {
        cleaned: ' ',
        wordsInBibliography,
        bibVisibleText: bibSegments.join(' '),
      };
    }
  }

  return {
    cleaned:
      sourceKind === 'tex' ? cleaned.replace(BIBITEM_STRIP_REGEX, ' ') : cleaned,
    wordsInBibliography,
    bibVisibleText: bibSegments.join(' '),
  };
}

function extractBibEntryProseFields(body: string): string[] {
  const fieldParts: string[] = [];

  for (const fieldRe of PROSE_FIELD_REGEXES) {
    const fm = fieldRe.exec(body);
    if (!fm) continue;
    let valIdx = fm.index + fm[0].length;
    while (valIdx < body.length && /\s/.test(body[valIdx])) valIdx++;
    if (valIdx >= body.length) continue;

    let val = '';
    if (body[valIdx] === '{') {
      let fDepth = 1;
      let k = valIdx + 1;
      while (k < body.length && fDepth > 0) {
        if (body[k] === '\\') {
          k += 2;
          continue;
        }
        if (body[k] === '{') fDepth++;
        else if (body[k] === '}') fDepth--;
        k++;
      }
      val = body.slice(valIdx + 1, k - 1);
    } else if (body[valIdx] === '"') {
      let k = valIdx + 1;
      while (k < body.length) {
        if (body[k] === '\\') {
          k += 2;
          continue;
        }
        if (body[k] === '"') break;
        k++;
      }
      val = body.slice(valIdx + 1, k);
    } else {
      const bare = BARE_VALUE_REGEX.exec(body.slice(valIdx));
      val = bare ? bare[1].trim() : '';
    }

    const cleanVal = val.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
    if (cleanVal) {
      fieldParts.push(cleanVal);
    }
  }

  return fieldParts;
}

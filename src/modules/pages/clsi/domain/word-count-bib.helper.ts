/**
 * modules/pages/clsi/domain/word-count-bib.helper.ts
 * Pure helper to synthesize a minimal `.bbl` bibliography from `.tex` citations and `.bib` sources
 * when compiled `output.bbl` is not available yet.
 */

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
  const entryStartRe = /@([a-zA-Z]+)\s*\{\s*([^,\s{}]+)\s*,/g;

  for (const bib of validBibs) {
    let match: RegExpExecArray | null;
    entryStartRe.lastIndex = 0;
    while ((match = entryStartRe.exec(bib)) !== null) {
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
      entryStartRe.lastIndex = pos;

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

function extractBibEntryProseFields(body: string): string[] {
  const fieldParts: string[] = [];

  for (const fieldName of PROSE_FIELDS) {
    const fieldRe = new RegExp(`\\b${fieldName}\\s*=\\s*`, 'i');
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
      const bare = /^([^,\r\n}]+)/.exec(body.slice(valIdx));
      val = bare ? bare[1].trim() : '';
    }

    const cleanVal = val.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
    if (cleanVal) {
      fieldParts.push(cleanVal);
    }
  }

  return fieldParts;
}

/**
 * citations/domain/bibtex-parser.domain.ts
 * BibTeX parser powered by `@citation-js/plugin-bibtex` with in-place span upserts.
 */

import { plugins } from '@citation-js/core';
import '@citation-js/plugin-bibtex';
import { BibEntry } from './bib-entry.domain';
import { CitationKeyVo } from './value-objects.domain';

export type ConflictPolicy = 'overwrite' | 'skip' | 'rename';

export interface UpsertBibBatchItem {
  key: string;
  bibString: string;
  doi?: string;
  title?: string;
  isGeneratedKey?: boolean;
}

interface CitationJsRawBibtexEntry {
  type?: string;
  label?: string;
  properties?: Record<string, unknown>;
}

function normalizeDoiForCompare(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/^\{+|\}+$/g, '')
    .replace(/^"+|"+$/g, '')
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .toLowerCase();
}

function normalizeTitleForCompare(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/[{}"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractFieldFromBibSpan(spanText: string, field: 'doi' | 'title'): string {
  const re = new RegExp(`\\b${field}\\s*=\\s*([{"])`, 'i');
  const match = re.exec(spanText);
  if (!match) return '';
  const delim = match[1];
  const valueStart = match.index + match[0].length;
  if (delim === '"') {
    const closeQuote = spanText.indexOf('"', valueStart);
    return closeQuote >= 0 ? spanText.slice(valueStart, closeQuote) : '';
  }
  const closeBrace = BibtexParser.findMatchingClosingBrace(spanText, valueStart - 1);
  return closeBrace >= valueStart ? spanText.slice(valueStart, closeBrace) : '';
}

function isDistinctScholarlyReference(
  existing: { doi?: string; title?: string },
  incoming: UpsertBibBatchItem,
): boolean {
  const exDoi = normalizeDoiForCompare(existing.doi);
  const inDoi = normalizeDoiForCompare(incoming.doi);
  if (exDoi && inDoi) {
    return exDoi !== inDoi;
  }
  if (!incoming.isGeneratedKey) {
    return false;
  }
  const exTitle = normalizeTitleForCompare(existing.title);
  const inTitle = normalizeTitleForCompare(incoming.title);
  if (exTitle && inTitle) {
    return exTitle !== inTitle;
  }
  return Boolean(exDoi) !== Boolean(inDoi);
}

function alphaSuffix(indexOneBased: number): string {
  let n = indexOneBased;
  let out = '';
  while (n > 0) {
    n--;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function nextAlphaDisambiguatedKey(
  baseKey: string,
  usedKeysLower: ReadonlySet<string>,
): string {
  let idx = 2; // 2 -> 'b', 3 -> 'c', ...
  let candidate = `${baseKey}_${alphaSuffix(idx)}`;
  while (usedKeysLower.has(candidate.toLowerCase())) {
    idx++;
    candidate = `${baseKey}_${alphaSuffix(idx)}`;
  }
  return candidate;
}

function rewriteBibEntryHeaderKey(bibString: string, nextKey: string): string {
  return bibString.replace(
    /^(@[a-zA-Z]+\s*[{(]\s*)([^,\s}()]+)(\s*,)/,
    `$1${nextKey}$3`,
  );
}

export class BibtexParser {
  public parse(rawBibtex: string): BibEntry[] {
    if (!rawBibtex || typeof rawBibtex !== 'string') return [];

    let rawEntries: CitationJsRawBibtexEntry[] = [];
    try {
      const stripped = BibtexParser.maskCommentsPreserveLength(rawBibtex);
      const parsed: unknown = plugins.input.chainLink(stripped);
      if (Array.isArray(parsed)) {
        rawEntries = parsed.filter(
          (item): item is CitationJsRawBibtexEntry =>
            Boolean(item) && typeof item === 'object',
        );
      }
    } catch (err: unknown) {
      // Malformed BibTeX input returns empty list safely
      void err;
      return [];
    }

    const entries: BibEntry[] = [];
    for (const item of rawEntries) {
      const entryType = (item.type || '').toLowerCase();
      const rawKey = (item.label || '').trim();
      if (
        !entryType ||
        !rawKey ||
        entryType === 'comment' ||
        entryType === 'preamble' ||
        entryType === 'string'
      ) {
        continue;
      }

      const fields: Record<string, string> = {};
      if (item.properties && typeof item.properties === 'object') {
        for (const [k, v] of Object.entries(item.properties)) {
          const fieldName = k.toLowerCase().trim();
          if (!fieldName || v === null || v === undefined) continue;
          const strVal = String(v).replace(/\s+/g, ' ').trim();
          if (strVal.length > 0) {
            fields[fieldName] = strVal;
          }
        }
      }

      try {
        const sanitizedKey = CitationKeyVo.sanitize(rawKey);
        entries.push(
          new BibEntry({
            key: sanitizedKey || rawKey,
            entryType,
            fields,
          }),
        );
      } catch (err: unknown) {
        // Skip entry if key cannot be sanitized into valid BibTeX identifier
        void err;
      }
    }

    return entries;
  }

  public format(entries: BibEntry[]): string {
    return entries.map((e) => e.toBibtexString()).join('\n\n');
  }

  public static findMatchingClosingBrace(
    text: string,
    openBraceIdx: number,
  ): number {
    let depth = 0;
    for (let i = openBraceIdx; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  public static maskCommentsPreserveLength(text: string): string {
    if (!text) return '';
    const chunks: string[] = [];
    let chunkStart = 0;
    let braceDepth = 0;
    let inQuotes = false;
    let i = 0;

    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
        i++;
        continue;
      }
      if (ch === '"' && braceDepth === 0) {
        inQuotes = !inQuotes;
        i++;
        continue;
      }
      if (ch === '%' && braceDepth === 0 && !inQuotes) {
        if (i > chunkStart) chunks.push(text.slice(chunkStart, i));
        let lineEnd = text.indexOf('\n', i);
        if (lineEnd === -1) lineEnd = text.length;
        chunks.push(' '.repeat(lineEnd - i));
        i = lineEnd;
        chunkStart = i;
        continue;
      }
      i++;
    }

    if (chunkStart < text.length) chunks.push(text.slice(chunkStart));
    return chunks.join('');
  }

  public static upsertEntriesBatch(
    text: string,
    entries: UpsertBibBatchItem[],
    conflictPolicy: ConflictPolicy = 'overwrite',
  ): {
    text: string;
    conflicts: string[];
    renamedKeys: Record<string, string>;
    resolvedKeys: string[];
  } {
    if (entries.length === 0) {
      return { text, conflicts: [], renamedKeys: {}, resolvedKeys: [] };
    }

    const maskedText = BibtexParser.maskCommentsPreserveLength(text);
    const keyToSpans = new Map<string, Array<{ start: number; end: number }>>();
    const entryStartRegex = /@([a-zA-Z]+)\s*([{(])\s*([^,\s}()]+)\s*,/g;

    let match: RegExpExecArray | null;
    while ((match = entryStartRegex.exec(maskedText)) !== null) {
      const entryType = match[1].toLowerCase();
      const openDelim = match[2];
      const openIdx = match.index + match[0].indexOf(openDelim);
      const closeIdx =
        openDelim === '('
          ? BibtexParser.findMatchingClosingParen(maskedText, openIdx)
          : BibtexParser.findMatchingClosingBrace(maskedText, openIdx);
      if (closeIdx === -1) break;
      if (
        entryType === 'comment' ||
        entryType === 'preamble' ||
        entryType === 'string'
      ) {
        entryStartRegex.lastIndex = closeIdx + 1;
        continue;
      }

      const normKey = match[3].trim().toLowerCase();
      let spans = keyToSpans.get(normKey);
      if (!spans) {
        spans = [];
        keyToSpans.set(normKey, spans);
      }
      spans.push({ start: match.index, end: closeIdx + 1 });
      entryStartRegex.lastIndex = closeIdx + 1;
    }

    const usedKeys = new Set<string>(keyToSpans.keys());
    const prepared: Array<{ item: UpsertBibBatchItem; inputIndex: number }> = [];
    const seenBatchByKey = new Map<
      string,
      { item: UpsertBibBatchItem; prepIndex: number }
    >();
    const resolvedKeys = entries.map((e) => e.key);
    const conflicts: string[] = [];
    const renamedKeys: Record<string, string> = {};

    // Pre-disambiguate intra-batch collisions when distinct references share a key
    for (let idx = 0; idx < entries.length; idx++) {
      const rawItem = entries[idx];
      const item: UpsertBibBatchItem = {
        ...rawItem,
        doi: rawItem.doi ?? extractFieldFromBibSpan(rawItem.bibString, 'doi'),
        title:
          rawItem.title ?? extractFieldFromBibSpan(rawItem.bibString, 'title'),
      };
      const norm = item.key.trim().toLowerCase();
      const prior = seenBatchByKey.get(norm);
      if (prior) {
        if (isDistinctScholarlyReference(prior.item, item)) {
          const disambig = nextAlphaDisambiguatedKey(item.key, usedKeys);
          usedKeys.add(disambig.toLowerCase());
          renamedKeys[item.key] = disambig;
          resolvedKeys[idx] = disambig;
          const rewritten: UpsertBibBatchItem = {
            ...item,
            key: disambig,
            bibString: rewriteBibEntryHeaderKey(item.bibString, disambig),
          };
          const prepIndex = prepared.length;
          prepared.push({ item: rewritten, inputIndex: idx });
          seenBatchByKey.set(disambig.toLowerCase(), {
            item: rewritten,
            prepIndex,
          });
          continue;
        }
        // Same reference in batch: last-write-wins at prior slot
        prepared[prior.prepIndex] = { item, inputIndex: idx };
        seenBatchByKey.set(norm, { item, prepIndex: prior.prepIndex });
        continue;
      }
      usedKeys.add(norm);
      const prepIndex = prepared.length;
      prepared.push({ item, inputIndex: idx });
      seenBatchByKey.set(norm, { item, prepIndex });
    }

    const ops: Array<{
      start: number;
      end: number;
      replacement: string;
      stripTrailingWs: boolean;
    }> = [];
    const toAppend: string[] = [];

    for (const { item, inputIndex } of prepared) {
      const norm = item.key.trim().toLowerCase();
      const spans = keyToSpans.get(norm);
      if (spans && spans.length > 0) {
        if (conflictPolicy === 'skip') {
          conflicts.push(item.key);
          continue;
        }
        if (conflictPolicy === 'rename') {
          conflicts.push(item.key);
          let suffix = 2;
          let candidate = `${item.key}_${suffix}`;
          while (usedKeys.has(candidate.toLowerCase())) {
            suffix++;
            candidate = `${item.key}_${suffix}`;
          }
          usedKeys.add(candidate.toLowerCase());
          renamedKeys[item.key] = candidate;
          resolvedKeys[inputIndex] = candidate;
          toAppend.push(rewriteBibEntryHeaderKey(item.bibString, candidate));
          continue;
        }

        // Default 'overwrite': auto-disambiguate (_b, _c) if existing span is a distinct work/DOI
        const existingSpanText = text.slice(spans[0].start, spans[0].end);
        const existingMeta = {
          doi: extractFieldFromBibSpan(existingSpanText, 'doi'),
          title: extractFieldFromBibSpan(existingSpanText, 'title'),
        };
        if (isDistinctScholarlyReference(existingMeta, item)) {
          conflicts.push(item.key);
          const candidate = nextAlphaDisambiguatedKey(item.key, usedKeys);
          usedKeys.add(candidate.toLowerCase());
          renamedKeys[item.key] = candidate;
          resolvedKeys[inputIndex] = candidate;
          toAppend.push(rewriteBibEntryHeaderKey(item.bibString, candidate));
          continue;
        }

        conflicts.push(item.key);
        spans.forEach((span, idx) => {
          ops.push({
            start: span.start,
            end: span.end,
            replacement: idx === 0 ? item.bibString : '',
            stripTrailingWs: idx > 0,
          });
        });
      } else {
        usedKeys.add(norm);
        toAppend.push(item.bibString);
      }
    }

    let patched = text;
    if (ops.length > 0) {
      ops.sort((a, b) => a.start - b.start);
      const chunks: string[] = [];
      let cursor = 0;
      for (const op of ops) {
        if (op.start < cursor) continue;
        chunks.push(text.slice(cursor, op.start));
        if (op.replacement) {
          chunks.push(op.replacement);
          cursor = op.end;
        } else {
          let nextCursor = op.end;
          if (op.stripTrailingWs) {
            while (nextCursor < text.length && /\s/.test(text[nextCursor])) {
              nextCursor++;
            }
          }
          cursor = nextCursor;
        }
      }
      chunks.push(text.slice(cursor));
      patched = chunks.join('');
    }

    if (toAppend.length > 0) {
      const trimmed = patched.replace(/\s+$/, '');
      const appendedBlock = toAppend.join('\n\n');
      patched = trimmed
        ? `${trimmed}\n\n${appendedBlock}\n`
        : `${appendedBlock}\n`;
    }

    return { text: patched, conflicts, renamedKeys, resolvedKeys };
  }

  public static findMatchingClosingParen(
    text: string,
    openParenIdx: number,
  ): number {
    let parenDepth = 0;
    let braceDepth = 0;
    for (let i = openParenIdx; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === '(' && braceDepth === 0) parenDepth++;
      else if (ch === ')' && braceDepth === 0) {
        parenDepth--;
        if (parenDepth === 0) return i;
      }
    }
    return -1;
  }
}

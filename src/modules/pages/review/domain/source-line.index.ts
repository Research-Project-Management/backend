/**
 * GoF Flyweight indexing an immutable `sourceLines` snapshot lazily in O(L):
 * - Lazy `trimmedLines` / `exactLines` Map for O(1) full-line & multi-line interior checks
 * - Prefix-free compiled batch `Irregexp` scanner (`preindexBatchTargets`) resolving K inline
 *   substrings in a single O(L + K) native C++ pass
 * - Joined full-text + `lineStarts` binary search fallback (`findViaFullText`)
 */

export const LINE_AMBIGUOUS = -1;
export const LINE_NOT_FOUND = -2;

export type PreindexedTargetHit =
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'unique'; readonly line: number; readonly col: number };

const REGEX_META_ESCAPE = /[.*+?^${}()|[\]\\]/g;
const BATCH_REGEX_CHUNK_SIZE = 256;

function escapeRegexLiteral(raw: string): string {
  return raw.replace(REGEX_META_ESCAPE, '\\$&');
}

function partitionPrefixFreeGroups(targets: readonly string[]): string[][] {
  if (targets.length === 0) return [];
  const groups: string[][] = [];
  let remaining = [...targets].sort();

  while (remaining.length > 0) {
    const currentGroup: string[] = [];
    const deferred: string[] = [];
    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i];
      if (
        i + 1 < remaining.length &&
        remaining[i + 1].startsWith(candidate)
      ) {
        deferred.push(candidate);
      } else {
        currentGroup.push(candidate);
      }
    }
    for (let offset = 0; offset < currentGroup.length; offset += BATCH_REGEX_CHUNK_SIZE) {
      groups.push(currentGroup.slice(offset, offset + BATCH_REGEX_CHUNK_SIZE));
    }
    remaining = deferred;
  }

  return groups;
}

export class SourceLineIndex {
  private static readonly CACHE = new WeakMap<
    readonly string[],
    SourceLineIndex
  >();

  public readonly sourceLines: readonly string[];
  private computedMaxLineLength = -1;
  private exactLines: Map<string, number> | null = null;
  private trimmedLines: Map<string, number> | null = null;

  private fullText: string | null = null;
  private lineStarts: number[] | null = null;
  private hasEmbeddedNewline = false;
  private readonly preindexedHits = new Map<string, PreindexedTargetHit>();

  public constructor(sourceLines: readonly string[]) {
    this.sourceLines = sourceLines;
  }

  public static forLines(sourceLines: readonly string[]): SourceLineIndex {
    let idx = SourceLineIndex.CACHE.get(sourceLines);
    if (!idx) {
      idx = new SourceLineIndex(sourceLines);
      SourceLineIndex.CACHE.set(sourceLines, idx);
    }
    return idx;
  }

  public get maxLineLength(): number {
    if (this.computedMaxLineLength < 0) {
      let maxLen = 0;
      for (let i = 0; i < this.sourceLines.length; i++) {
        const len = (this.sourceLines[i] ?? '').length;
        if (len > maxLen) maxLen = len;
      }
      this.computedMaxLineLength = maxLen;
    }
    return this.computedMaxLineLength;
  }

  private ensureLineMaps(): void {
    if (this.trimmedLines !== null) return;
    const trimmedMap = new Map<string, number>();
    const exactMap = new Map<string, number>();
    let maxLen = 0;

    for (let i = 0; i < this.sourceLines.length; i++) {
      const line = this.sourceLines[i] ?? '';
      if (line.length > maxLen) maxLen = line.length;

      const prevExact = exactMap.get(line);
      if (prevExact === undefined) exactMap.set(line, i);
      else if (prevExact >= 0) exactMap.set(line, LINE_AMBIGUOUS);

      const trimmed = line.trim();
      if (trimmed.length > 0) {
        const prevTrim = trimmedMap.get(trimmed);
        if (prevTrim === undefined) trimmedMap.set(trimmed, i);
        else if (prevTrim >= 0) trimmedMap.set(trimmed, LINE_AMBIGUOUS);
      }
    }

    this.computedMaxLineLength = maxLen;
    this.exactLines = exactMap;
    this.trimmedLines = trimmedMap;
  }

  public getExactLineMatch(lineText: string): number | undefined {
    this.ensureLineMaps();
    return this.exactLines!.get(lineText);
  }

  public getTrimmedLineMatch(trimmedText: string): number | undefined {
    this.ensureLineMaps();
    return this.trimmedLines!.get(trimmedText);
  }

  private ensureFullText(): boolean {
    if (this.fullText === null) {
      const starts = new Array<number>(this.sourceLines.length);
      let cursor = 0;
      let embeddedNl = false;
      for (let i = 0; i < this.sourceLines.length; i++) {
        starts[i] = cursor;
        const l = this.sourceLines[i] ?? '';
        if (!embeddedNl && l.indexOf('\n') !== -1) embeddedNl = true;
        cursor += l.length + 1;
      }
      this.hasEmbeddedNewline = embeddedNl;
      this.lineStarts = starts;
      this.fullText = embeddedNl ? '' : this.sourceLines.join('\n');
    }
    return !this.hasEmbeddedNewline;
  }

  private offsetToLineCol(offset: number): { line: number; col: number } {
    const starts = this.lineStarts!;
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= offset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const line = lo - 1;
    return { line, col: offset - starts[line] };
  }

  /**
   * Pre-indexes a batch of target strings in a single O(L + K) native C++ regex scan
   * so subsequent `findViaFullText` lookups resolve in O(1) Map access.
   */
  public preindexBatchTargets(rawTargets: readonly string[]): void {
    if (rawTargets.length < 2 || !this.ensureFullText()) return;

    const unseen: string[] = [];
    const seenInCall = new Set<string>();
    for (let i = 0; i < rawTargets.length; i++) {
      const t = rawTargets[i];
      if (!t || this.preindexedHits.has(t) || seenInCall.has(t)) continue;
      seenInCall.add(t);
      unseen.push(t);
    }
    if (unseen.length < 2) return;

    for (let i = 0; i < unseen.length; i++) {
      this.preindexedHits.set(unseen[i], { kind: 'none' });
    }

    const text = this.fullText!;
    const groups = partitionPrefixFreeGroups(unseen);
    for (const group of groups) {
      const pattern = group.map(escapeRegexLiteral).join('|');
      const regex = new RegExp(pattern, 'g');
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        const matchedStr = match[0];
        const prev = this.preindexedHits.get(matchedStr);
        if (prev?.kind === 'none') {
          const pos = this.offsetToLineCol(match.index);
          this.preindexedHits.set(matchedStr, {
            kind: 'unique',
            line: pos.line,
            col: pos.col,
          });
        } else if (prev?.kind === 'unique') {
          this.preindexedHits.set(matchedStr, { kind: 'ambiguous' });
        }
        regex.lastIndex = match.index + 1;
      }
    }
  }

  public findViaFullText(
    expectedText: string,
  ): PreindexedTargetHit | { readonly kind: 'unsupported' } {
    const preindexed = this.preindexedHits.get(expectedText);
    if (preindexed !== undefined) {
      return preindexed;
    }

    if (!this.ensureFullText()) {
      return { kind: 'unsupported' };
    }

    const text = this.fullText!;
    const first = text.indexOf(expectedText);
    if (first < 0) {
      const noneHit: PreindexedTargetHit = { kind: 'none' };
      this.preindexedHits.set(expectedText, noneHit);
      return noneHit;
    }
    if (text.indexOf(expectedText, first + 1) >= 0) {
      const ambHit: PreindexedTargetHit = { kind: 'ambiguous' };
      this.preindexedHits.set(expectedText, ambHit);
      return ambHit;
    }

    const pos = this.offsetToLineCol(first);
    const uniqueHit: PreindexedTargetHit = {
      kind: 'unique',
      line: pos.line,
      col: pos.col,
    };
    this.preindexedHits.set(expectedText, uniqueHit);
    return uniqueHit;
  }
}

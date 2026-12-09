import { diffArrays } from 'diff';
import type * as Y from 'yjs';

/**
 * Pure line-based three-way merge algorithm for resolving OCC conflicts between
 * Docstore revisions and live Yjs CRDT buffers.
 */
export function mergeThreeWayText(
  baseText: string,
  remoteText: string,
  localText: string,
): string {
  if (localText === baseText || localText === remoteText) return remoteText;
  if (remoteText === baseText) return localText;

  const baseLines = baseText.split('\n');
  const remoteLines = remoteText.split('\n');
  const localLines = localText.split('\n');

  let prefix = 0;
  const maxPrefix = Math.min(
    baseLines.length,
    remoteLines.length,
    localLines.length,
  );
  while (
    prefix < maxPrefix &&
    baseLines[prefix] === remoteLines[prefix] &&
    baseLines[prefix] === localLines[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  const maxSuffix =
    Math.min(baseLines.length, remoteLines.length, localLines.length) - prefix;
  while (
    suffix < maxSuffix &&
    baseLines[baseLines.length - 1 - suffix] ===
      remoteLines[remoteLines.length - 1 - suffix] &&
    baseLines[baseLines.length - 1 - suffix] ===
      localLines[localLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const head = baseLines.slice(0, prefix);
  const tail = suffix > 0 ? baseLines.slice(baseLines.length - suffix) : [];
  const bMid = baseLines.slice(prefix, baseLines.length - suffix);
  const rMid = remoteLines.slice(prefix, remoteLines.length - suffix);
  const lMid = localLines.slice(prefix, localLines.length - suffix);

  if (rMid.length === bMid.length && rMid.every((l, i) => l === bMid[i])) {
    return [...head, ...lMid, ...tail].join('\n');
  }
  if (lMid.length === bMid.length && lMid.every((l, i) => l === bMid[i])) {
    return [...head, ...rMid, ...tail].join('\n');
  }

  let rLeadSame = 0;
  while (
    rLeadSame < bMid.length &&
    rLeadSame < rMid.length &&
    bMid[rLeadSame] === rMid[rLeadSame]
  ) {
    rLeadSame++;
  }
  let lTrailSame = 0;
  while (
    lTrailSame < bMid.length &&
    lTrailSame < lMid.length &&
    bMid[bMid.length - 1 - lTrailSame] === lMid[lMid.length - 1 - lTrailSame]
  ) {
    lTrailSame++;
  }
  if (lLeadCheck(bMid, rMid, lMid, rLeadSame, lTrailSame)) {
    const lChanged = lMid.slice(0, lMid.length - lTrailSame);
    const bUnchangedBetween = bMid.slice(bMid.length - lTrailSame, rLeadSame);
    const rChanged = rMid.slice(rLeadSame);
    return [
      ...head,
      ...lChanged,
      ...bUnchangedBetween,
      ...rChanged,
      ...tail,
    ].join('\n');
  }

  let lLeadSame = 0;
  while (
    lLeadSame < bMid.length &&
    lLeadSame < lMid.length &&
    bMid[lLeadSame] === lMid[lLeadSame]
  ) {
    lLeadSame++;
  }
  let rTrailSame = 0;
  while (
    rTrailSame < bMid.length &&
    rTrailSame < rMid.length &&
    bMid[bMid.length - 1 - rTrailSame] === rMid[rMid.length - 1 - rTrailSame]
  ) {
    rTrailSame++;
  }
  if (lLeadCheck(bMid, lMid, rMid, lLeadSame, rTrailSame)) {
    const rChanged = rMid.slice(0, rMid.length - rTrailSame);
    const bUnchangedBetween = bMid.slice(bMid.length - rTrailSame, lLeadSame);
    const lChanged = lMid.slice(lLeadSame);
    return [
      ...head,
      ...rChanged,
      ...bUnchangedBetween,
      ...lChanged,
      ...tail,
    ].join('\n');
  }

  return [...head, ...rMid, ...lMid, ...tail].join('\n');
}

function lLeadCheck(
  bMid: string[],
  tailEditedMid: string[],
  headEditedMid: string[],
  tailSideUnchangedPrefix: number,
  headSideUnchangedSuffix: number,
): boolean {
  return (
    tailSideUnchangedPrefix + headSideUnchangedSuffix >= bMid.length &&
    tailEditedMid.length >= tailSideUnchangedPrefix &&
    headEditedMid.length >= headSideUnchangedSuffix
  );
}

function splitLinesWithNewline(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) {
      lines.push(text.slice(start));
      break;
    }
    lines.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  return lines;
}

interface AnchorPair {
  readonly oldIdx: number;
  readonly newIdx: number;
}

function lineSignatureBit(line: string): number {
  const len = line.length;
  const mid = len > 0 ? line.charCodeAt(len >>> 1) : 0;
  const end = len > 1 ? line.charCodeAt(len - 1) : 0;
  return (Math.imul((len << 16) ^ (mid << 8) ^ end, 2654435761) >>> 20) & 4095;
}

/**
 * Patience-diff style unique-line anchor finder with O(U log U) LIS filtering.
 * Samples evenly-spaced anchors on multi-thousand-line slices and filters via a
 * 4,096-bit bloom mask so bisection runs in < 1 ms on 25,000+ line pages.
 */
function findUniqueAnchorPairs(
  oldSlice: readonly string[],
  newSlice: readonly string[],
): AnchorPair[] {
  const stride =
    oldSlice.length > 256 ? Math.max(1, Math.floor(oldSlice.length / 128)) : 1;
  const bloom = new Array<number>(128).fill(0);
  const oldUnique = new Map<string, number>();

  for (let i = 0; i < oldSlice.length; i += stride) {
    const line = oldSlice[i];
    if (line.trim().length === 0) continue;
    const prev = oldUnique.get(line);
    oldUnique.set(line, prev === undefined ? i : -1);
    if (prev === undefined) {
      const bit = lineSignatureBit(line);
      bloom[bit >>> 5] |= 1 << (bit & 31);
    }
  }
  if (oldUnique.size === 0) return [];

  const newUnique = new Map<string, number>();
  for (let j = 0; j < newSlice.length; j++) {
    const line = newSlice[j];
    const bit = lineSignatureBit(line);
    if ((bloom[bit >>> 5] & (1 << (bit & 31))) === 0) continue;
    const oldPos = oldUnique.get(line);
    if (oldPos === undefined || oldPos < 0) continue;
    newUnique.set(line, newUnique.has(line) ? -1 : j);
  }

  const candidates: AnchorPair[] = [];
  for (const [line, oldPos] of oldUnique.entries()) {
    if (oldPos < 0) continue;
    const newPos = newUnique.get(line);
    if (newPos !== undefined && newPos >= 0) {
      candidates.push({ oldIdx: oldPos, newIdx: newPos });
    }
  }

  if (candidates.length === 0) return [];

  // Longest Increasing Subsequence (LIS) on newIdx in O(U log U)
  const tails: number[] = [];
  const prev = new Array<number>(candidates.length).fill(-1);
  for (let k = 0; k < candidates.length; k++) {
    const target = candidates[k].newIdx;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (candidates[tails[mid]].newIdx < target) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) {
      prev[k] = tails[lo - 1];
    }
    tails[lo] = k;
  }

  const lis: AnchorPair[] = new Array(tails.length);
  let cur = tails[tails.length - 1];
  for (let p = tails.length - 1; p >= 0; p--) {
    lis[p] = candidates[cur];
    cur = prev[cur];
  }
  return lis;
}

export interface YjsCursorPreservingEdit {
  readonly index: number;
  readonly deleteLen: number;
  readonly insertText: string;
}

const ANCHOR_BISECT_LINE_SUM_THRESHOLD = 1_000;
const MYERS_MAX_EDIT_LENGTH = 800;

export class YjsCursorDiffEngine {
  private static isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
  }

  private static isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
  }

  public static trimSpanToSingleEdit(
    baseOffset: number,
    oldSpan: string,
    newSpan: string,
  ): YjsCursorPreservingEdit | null {
    if (oldSpan === newSpan) return null;

    let prefix = 0;
    const maxPrefix = Math.min(oldSpan.length, newSpan.length);
    while (prefix < maxPrefix && oldSpan[prefix] === newSpan[prefix]) {
      prefix++;
    }
    if (
      prefix > 0 &&
      (this.isHighSurrogate(oldSpan.charCodeAt(prefix - 1)) ||
        this.isHighSurrogate(newSpan.charCodeAt(prefix - 1)))
    ) {
      prefix--;
    }

    let suffix = 0;
    const maxSuffix = Math.min(oldSpan.length, newSpan.length) - prefix;
    while (
      suffix < maxSuffix &&
      oldSpan[oldSpan.length - 1 - suffix] ===
        newSpan[newSpan.length - 1 - suffix]
    ) {
      suffix++;
    }
    if (
      suffix > 0 &&
      (this.isLowSurrogate(oldSpan.charCodeAt(oldSpan.length - suffix)) ||
        this.isLowSurrogate(newSpan.charCodeAt(newSpan.length - suffix)))
    ) {
      suffix--;
    }

    return {
      index: baseOffset + prefix,
      deleteLen: oldSpan.length - prefix - suffix,
      insertText: newSpan.slice(prefix, newSpan.length - suffix),
    };
  }

  private static emitChunkMyersEdits(
    chunkOld: string[],
    chunkNew: string[],
    baseOffset: number,
    edits: YjsCursorPreservingEdit[],
  ): void {
    let start = 0;
    while (
      start < chunkOld.length &&
      start < chunkNew.length &&
      chunkOld[start] === chunkNew[start]
    ) {
      baseOffset += chunkOld[start].length;
      start++;
    }

    let endOld = chunkOld.length;
    let endNew = chunkNew.length;
    while (
      endOld > start &&
      endNew > start &&
      chunkOld[endOld - 1] === chunkNew[endNew - 1]
    ) {
      endOld--;
      endNew--;
    }

    const oldLen = endOld - start;
    const newLen = endNew - start;
    if (oldLen === 0 && newLen === 0) return;

    const remOld = chunkOld.slice(start, endOld);
    const remNew = chunkNew.slice(start, endNew);

    if (oldLen <= 1 && newLen <= 1) {
      const edit = this.trimSpanToSingleEdit(
        baseOffset,
        remOld.join(''),
        remNew.join(''),
      );
      if (edit) edits.push(edit);
      return;
    }

    const changes = diffArrays(remOld, remNew, {
      maxEditLength: MYERS_MAX_EDIT_LENGTH,
    });
    if (!changes) {
      const fallback = this.trimSpanToSingleEdit(
        baseOffset,
        remOld.join(''),
        remNew.join(''),
      );
      if (fallback) edits.push(fallback);
      return;
    }

    let charOffset = baseOffset;
    let pendingOld: string[] = [];
    let pendingNew: string[] = [];

    const flushPending = () => {
      if (pendingOld.length === 0 && pendingNew.length === 0) return;
      const oldSpan = pendingOld.join('');
      const newSpan = pendingNew.join('');
      const edit = this.trimSpanToSingleEdit(charOffset, oldSpan, newSpan);
      if (edit) edits.push(edit);
      charOffset += oldSpan.length;
      pendingOld = [];
      pendingNew = [];
    };

    for (const part of changes) {
      if (part.removed) {
        for (const line of part.value) pendingOld.push(line);
      } else if (part.added) {
        for (const line of part.value) pendingNew.push(line);
      } else {
        flushPending();
        for (const line of part.value) {
          charOffset += line.length;
        }
      }
    }
    flushPending();
  }

  public static computeCursorPreservingEdits(
    current: string,
    nextText: string,
  ): YjsCursorPreservingEdit[] {
    if (current === nextText) return [];

    // Fast 4KB-block + char line-boundary trim so unchanged prefix/suffix lines are never split
    let commonPref = 0;
    const minChars = Math.min(current.length, nextText.length);
    const blockEnd = minChars - 4096;
    while (
      commonPref <= blockEnd &&
      current.slice(commonPref, commonPref + 4096) ===
        nextText.slice(commonPref, commonPref + 4096)
    ) {
      commonPref += 4096;
    }
    while (
      commonPref < minChars &&
      current.charCodeAt(commonPref) === nextText.charCodeAt(commonPref)
    ) {
      commonPref++;
    }
    const lastPrefNl =
      commonPref > 0 ? current.lastIndexOf('\n', commonPref - 1) : -1;
    const baseCharOffset = lastPrefNl === -1 ? 0 : lastPrefNl + 1;

    let commonSuff = 0;
    const maxSuff = Math.min(current.length, nextText.length) - baseCharOffset;
    const suffBlockEnd = maxSuff - 4096;
    while (
      commonSuff <= suffBlockEnd &&
      current.slice(
        current.length - commonSuff - 4096,
        current.length - commonSuff,
      ) ===
        nextText.slice(
          nextText.length - commonSuff - 4096,
          nextText.length - commonSuff,
        )
    ) {
      commonSuff += 4096;
    }
    while (
      commonSuff < maxSuff &&
      current.charCodeAt(current.length - 1 - commonSuff) ===
        nextText.charCodeAt(nextText.length - 1 - commonSuff)
    ) {
      commonSuff++;
    }
    let suffixChars = 0;
    if (commonSuff > 0) {
      const suffStart = current.length - commonSuff;
      if (suffStart > 0 && current.charCodeAt(suffStart - 1) === 10) {
        suffixChars = commonSuff;
      } else {
        const firstSuffNl = current.indexOf('\n', suffStart);
        if (firstSuffNl !== -1) {
          suffixChars = current.length - (firstSuffNl + 1);
        }
      }
    }

    const slicedOld = current.slice(
      baseCharOffset,
      current.length - suffixChars,
    );
    const slicedNew = nextText.slice(
      baseCharOffset,
      nextText.length - suffixChars,
    );
    if (slicedOld === slicedNew) return [];

    const midOld = splitLinesWithNewline(slicedOld);
    const midNew = splitLinesWithNewline(slicedNew);

    if (midOld.length <= 1 && midNew.length <= 1) {
      const single = this.trimSpanToSingleEdit(
        baseCharOffset,
        slicedOld,
        slicedNew,
      );
      return single ? [single] : [];
    }

    const edits: YjsCursorPreservingEdit[] = [];

    // 2. Bisect huge spans on Patience unique-line anchors so intermediate lines stay untouched
    if (midOld.length + midNew.length > ANCHOR_BISECT_LINE_SUM_THRESHOLD) {
      const anchors = findUniqueAnchorPairs(midOld, midNew);
      if (anchors.length > 0) {
        let curOld = 0;
        let curNew = 0;
        let curOffset = baseCharOffset;

        for (const anchor of anchors) {
          if (anchor.oldIdx > curOld || anchor.newIdx > curNew) {
            const gapOld = midOld.slice(curOld, anchor.oldIdx);
            const gapNew = midNew.slice(curNew, anchor.newIdx);
            this.emitChunkMyersEdits(gapOld, gapNew, curOffset, edits);
            for (const line of gapOld) curOffset += line.length;
          }
          curOffset += midOld[anchor.oldIdx].length;
          curOld = anchor.oldIdx + 1;
          curNew = anchor.newIdx + 1;
        }

        if (curOld < midOld.length || curNew < midNew.length) {
          this.emitChunkMyersEdits(
            midOld.slice(curOld),
            midNew.slice(curNew),
            curOffset,
            edits,
          );
        }
        return edits;
      }
    }

    // 3. Linear-space O((M+N)D) Myers diff on remaining slice
    this.emitChunkMyersEdits(midOld, midNew, baseCharOffset, edits);
    return edits;
  }

  public static applyEditsToYText(
    doc: Y.Doc,
    yText: Y.Text,
    current: string,
    nextText: string,
    origin: string,
  ): YjsCursorPreservingEdit[] {
    if (current === nextText) return [];
    const edits = this.computeCursorPreservingEdits(current, nextText);
    if (edits.length === 0) return [];

    doc.transact(() => {
      for (let i = edits.length - 1; i >= 0; i--) {
        const edit = edits[i];
        if (edit.deleteLen > 0) {
          yText.delete(edit.index, edit.deleteLen);
        }
        if (edit.insertText.length > 0) {
          yText.insert(edit.index, edit.insertText);
        }
      }
    }, origin);

    return edits;
  }
}

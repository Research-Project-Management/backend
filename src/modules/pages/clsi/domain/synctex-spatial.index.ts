/**
 * modules/pages/clsi/domain/synctex-spatial.index.ts
 * Pure GoF Flyweight Spatial Index and zero-regex line scanner for SyncTeX coordinate records.
 */

export interface SyncTexInputFile {
  tag: number;
  path: string;
  normalizedPath: string;
  basename: string;
}

export interface SyncTexRecord {
  tag: number;
  line: number;
  col: number;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  seq?: number;
}

export interface SyncTexSpatialIndex {
  readonly inputsByNormalizedPath: ReadonlyMap<string, number>;
  readonly inputsByBasename: ReadonlyMap<string, readonly number[]>;
  readonly firstRecordByTagAndLine: ReadonlyMap<
    number,
    ReadonlyMap<number, SyncTexRecord>
  >;
  readonly sortedLinesByTag: ReadonlyMap<number, Int32Array>;
  readonly firstRecordByLine: ReadonlyMap<number, SyncTexRecord>;
  readonly sortedAllLines: Int32Array;
  readonly recordsByPageSortedY: ReadonlyMap<number, readonly SyncTexRecord[]>;
  readonly maxBoxHeightSpByPage: ReadonlyMap<number, number>;
}

export function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

export function isRecordPrefixCode(code: number): boolean {
  // 'x'=120, 'k'=107, 'h'=104, 'v'=118, 'g'=103, '['=91, '('=40, '$'=36
  return (
    code === 104 ||
    code === 120 ||
    code === 107 ||
    code === 103 ||
    code === 118 ||
    code === 40 ||
    code === 91 ||
    code === 36
  );
}

export function lowerBoundInt32(arr: Int32Array, target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function lowerBoundRecordY(
  arr: readonly SyncTexRecord[],
  targetY: number,
): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]!.y < targetY) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function buildSortedKeysArray(
  map: ReadonlyMap<number, SyncTexRecord>,
): Int32Array {
  const arr = new Int32Array(map.size);
  let i = 0;
  for (const k of map.keys()) arr[i++] = k;
  arr.sort();
  return arr;
}

export function findNearestLineRecord(
  lineMap: ReadonlyMap<number, SyncTexRecord>,
  sortedLines: Int32Array,
  targetLine: number,
): { record: SyncTexRecord; diff: number } | null {
  if (sortedLines.length === 0) return null;
  const exact = lineMap.get(targetLine);
  if (exact) return { record: exact, diff: 0 };

  const idx = lowerBoundInt32(sortedLines, targetLine);
  let bestRec: SyncTexRecord | null = null;
  let bestDiff = Infinity;

  if (idx < sortedLines.length) {
    const rightLine = sortedLines[idx]!;
    const rightRec = lineMap.get(rightLine);
    if (rightRec) {
      bestRec = rightRec;
      bestDiff = rightLine - targetLine;
    }
  }
  if (idx > 0) {
    const leftLine = sortedLines[idx - 1]!;
    const leftDiff = targetLine - leftLine;
    const leftRec = lineMap.get(leftLine);
    if (
      leftRec &&
      (leftDiff < bestDiff ||
        (leftDiff === bestDiff &&
          (leftRec.seq ?? 0) < (bestRec?.seq ?? Infinity)))
    ) {
      bestRec = leftRec;
      bestDiff = leftDiff;
    }
  }
  return bestRec ? { record: bestRec, diff: bestDiff } : null;
}

export function parseFastRecordLine(
  text: string,
  start: number,
  end: number,
  currentPage: number,
  seq: number,
): SyncTexRecord | null {
  const prefix = text.charCodeAt(start);
  let pos = start + 1;
  if (pos >= end || !isDigitCode(text.charCodeAt(pos))) return null;

  let tag = 0;
  while (pos < end && isDigitCode(text.charCodeAt(pos))) {
    tag = tag * 10 + (text.charCodeAt(pos) - 48);
    pos++;
  }
  if (pos >= end || text.charCodeAt(pos) !== 44) return null;
  pos++;
  if (pos >= end || !isDigitCode(text.charCodeAt(pos))) return null;

  let line = 0;
  while (pos < end && isDigitCode(text.charCodeAt(pos))) {
    line = line * 10 + (text.charCodeAt(pos) - 48);
    pos++;
  }
  if ((prefix === 91 || prefix === 40) && line === 0) return null;
  if (pos >= end) return null;

  const readSignedInt = (): { ok: boolean; value: number } => {
    if (pos >= end) return { ok: false, value: 0 };
    let neg = false;
    if (text.charCodeAt(pos) === 45) {
      neg = true;
      pos++;
    }
    if (pos >= end || !isDigitCode(text.charCodeAt(pos))) {
      return { ok: false, value: 0 };
    }
    let val = 0;
    while (pos < end && isDigitCode(text.charCodeAt(pos))) {
      val = val * 10 + (text.charCodeAt(pos) - 48);
      pos++;
    }
    return { ok: true, value: neg ? -val : val };
  };

  let col = 0;
  if (text.charCodeAt(pos) === 44) {
    pos++;
    const parsedCol = readSignedInt();
    if (!parsedCol.ok) return null;
    col = parsedCol.value;
  }
  if (pos >= end || text.charCodeAt(pos) !== 58) return null;
  pos++;

  const parsedX = readSignedInt();
  if (!parsedX.ok || pos >= end || text.charCodeAt(pos) !== 44) return null;
  pos++;

  const parsedY = readSignedInt();
  if (!parsedY.ok) return null;

  let w = 0;
  let h = 0;
  if (pos < end && text.charCodeAt(pos) === 58) {
    pos++;
    const parsedW = readSignedInt();
    if (parsedW.ok && pos < end && text.charCodeAt(pos) === 44) {
      pos++;
      const parsedH = readSignedInt();
      if (parsedH.ok) {
        w = parsedW.value;
        h = parsedH.value;
      }
    }
  }

  return {
    tag,
    line,
    col,
    page: currentPage,
    x: parsedX.value,
    y: parsedY.value,
    w,
    h,
    seq,
  };
}

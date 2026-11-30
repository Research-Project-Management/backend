import {
  YjsCursorDiffEngine,
  type YjsCursorPreservingEdit,
} from './merge';

/**
 * GoF Flyweight precomputing newline start offsets in O(N) using V8 SIMD `indexOf`
 * so repeated `offsetToLineCol` lookups execute via binary search in O(log L)
 * and `lineColToOffset` executes in O(1).
 */
export class LineOffsetsIndex {
  public readonly textLength: number;
  private readonly starts: readonly number[];
  private lazyTypedStarts: Int32Array | null = null;

  private constructor(textLength: number, starts: readonly number[]) {
    this.textLength = textLength;
    this.starts = starts;
  }

  public static fromText(text: string): LineOffsetsIndex {
    const starts: number[] = [0];
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const nl = text.indexOf('\n', searchFrom);
      if (nl === -1) break;
      starts.push(nl + 1);
      searchFrom = nl + 1;
    }
    return new LineOffsetsIndex(text.length, starts);
  }

  public get lineStarts(): Int32Array {
    if (this.lazyTypedStarts === null) {
      this.lazyTypedStarts = Int32Array.from(this.starts);
    }
    return this.lazyTypedStarts;
  }

  public get lineCount(): number {
    return this.starts.length;
  }

  public offsetToLineCol(rawOffset: number): { line: number; col: number } {
    const clamped = Math.max(0, Math.min(rawOffset, this.textLength));
    const arr = this.starts;
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] <= clamped) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const line = lo - 1;
    return { line, col: clamped - arr[line] };
  }

  public lineColToOffset(targetLine: number, targetCol: number): number {
    const safeLine = Math.max(0, targetLine);
    const safeCol = Math.max(0, targetCol);
    const arr = this.starts;
    if (safeLine >= arr.length) {
      return this.textLength;
    }
    const lineStart = arr[safeLine];
    const maxOffsetOnLine =
      safeLine + 1 < arr.length ? arr[safeLine + 1] - 1 : this.textLength;
    return Math.min(lineStart + safeCol, maxOffsetOnLine);
  }
}

/**
 * GoF Flyweight precomputing cumulative offset deltas from a single Myers/Patience
 * diff pass (`computeCursorPreservingEdits`) so arbitrary anchor offsets map from
 * `sourceText` to `targetText` in O(log E) via binary search instead of O(N * D) per item.
 */
export class DiffOffsetMapper {
  private readonly targetLength: number;
  private readonly isIdentity: boolean;
  private readonly editStarts: readonly number[];
  private readonly editEnds: readonly number[];
  private readonly prefixDeltas: readonly number[];

  private constructor(
    targetLength: number,
    isIdentity: boolean,
    editStarts: readonly number[],
    editEnds: readonly number[],
    prefixDeltas: readonly number[],
  ) {
    this.targetLength = targetLength;
    this.isIdentity = isIdentity;
    this.editStarts = editStarts;
    this.editEnds = editEnds;
    this.prefixDeltas = prefixDeltas;
  }

  public static identity(targetLength: number): DiffOffsetMapper {
    return new DiffOffsetMapper(targetLength, true, [], [], [0]);
  }

  public static fromEdits(
    edits: readonly YjsCursorPreservingEdit[],
    targetLength: number,
  ): DiffOffsetMapper {
    if (edits.length === 0) {
      return DiffOffsetMapper.identity(targetLength);
    }
    const count = edits.length;
    const editStarts = new Array<number>(count);
    const editEnds = new Array<number>(count);
    const prefixDeltas = new Array<number>(count + 1);
    prefixDeltas[0] = 0;
    let cumulative = 0;

    for (let i = 0; i < count; i++) {
      const edit = edits[i];
      editStarts[i] = edit.index;
      editEnds[i] = edit.index + edit.deleteLen;
      cumulative += edit.insertText.length - edit.deleteLen;
      prefixDeltas[i + 1] = cumulative;
    }

    return new DiffOffsetMapper(
      targetLength,
      false,
      editStarts,
      editEnds,
      prefixDeltas,
    );
  }

  public static fromTexts(
    sourceText: string,
    targetText: string,
  ): DiffOffsetMapper {
    if (sourceText === targetText) {
      return DiffOffsetMapper.identity(targetText.length);
    }
    const edits = YjsCursorDiffEngine.computeCursorPreservingEdits(
      sourceText,
      targetText,
    );
    return DiffOffsetMapper.fromEdits(edits, targetText.length);
  }

  public mapOffset(fromOffset: number): number {
    if (this.isIdentity) {
      return Math.max(0, Math.min(this.targetLength, fromOffset));
    }

    const ends = this.editEnds;
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] <= fromOffset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const delta = this.prefixDeltas[lo];
    if (lo < this.editStarts.length && this.editStarts[lo] < fromOffset) {
      return Math.max(
        0,
        Math.min(this.targetLength, this.editStarts[lo] + delta),
      );
    }
    return Math.max(0, Math.min(this.targetLength, fromOffset + delta));
  }
}

/**
 * Pure O(L + K) top-down Piece-Wise Builder assembling patched document lines
 * in a single pass without `Array.splice` shifting or repeated string slicing.
 */

import { LineSpanMatcher } from './anchor-relocator.domain';
import { TrackChange } from './change.domain';

export type PrimitivePatchAction = 'remove' | 'insert';

export interface ResolvedPieceOp {
  readonly change: TrackChange;
  readonly action: PrimitivePatchAction;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly noop: boolean;
}

export function canExecutePieceWiseStream(
  sortedOps: readonly ResolvedPieceOp[],
  linesCount: number,
): boolean {
  if (linesCount === 0) return false;
  let prevEndLine = 0;
  let prevEndCol = 0;
  let lastRemoveStartLine = -1;
  let lastRemoveStartCol = -1;
  let lastInsertLine = -1;
  let lastInsertCol = -1;

  for (const op of sortedOps) {
    if (op.noop) continue;
    if (op.startLine < 0 || op.startLine >= linesCount) return false;

    const sLine = op.startLine;
    const sCol = Math.max(0, op.startCol);

    if (op.action === 'remove') {
      if (
        sLine < prevEndLine ||
        (sLine === prevEndLine && sCol < prevEndCol)
      ) {
        return false;
      }
      const eLine = Math.max(sLine, Math.min(op.endLine, linesCount - 1));
      const eCol = Math.max(0, op.endCol);
      lastRemoveStartLine = sLine;
      lastRemoveStartCol = sCol;
      prevEndLine = eLine;
      prevEndCol = eCol;
    } else {
      if (sLine === lastInsertLine && sCol === lastInsertCol) {
        return false;
      }
      const pairedWithPrecedingRemove =
        sLine === lastRemoveStartLine && sCol === lastRemoveStartCol;
      if (
        !pairedWithPrecedingRemove &&
        (sLine < prevEndLine || (sLine === prevEndLine && sCol < prevEndCol))
      ) {
        return false;
      }
      lastInsertLine = sLine;
      lastInsertCol = sCol;
      if (!pairedWithPrecedingRemove) {
        prevEndLine = sLine;
        prevEndCol = sCol;
      }
    }
  }
  return true;
}

export function buildPieceWiseLines(
  initialLines: readonly string[],
  sortedOps: readonly ResolvedPieceOp[],
): { lines: string[]; mutated: boolean } {
  const totalLines = initialLines.length;
  const outLines: string[] = [];
  let curLine = 0;
  let curCol = 0;
  let hasOpenLine = false;
  let openLine = '';
  let mutated = false;

  const advanceTo = (targetLine: number, targetCol: number): void => {
    const clampedTargetCol = Math.min(
      targetCol,
      (initialLines[targetLine] ?? '').length,
    );
    if (targetLine === curLine) {
      const seg = (initialLines[curLine] ?? '').slice(curCol, clampedTargetCol);
      if (!hasOpenLine) {
        openLine = seg;
        hasOpenLine = true;
      } else {
        openLine += seg;
      }
      curCol = clampedTargetCol;
      return;
    }

    if (hasOpenLine) {
      outLines.push(openLine + (initialLines[curLine] ?? '').slice(curCol));
      hasOpenLine = false;
      openLine = '';
    } else {
      outLines.push(initialLines[curLine] ?? '');
    }

    for (let l = curLine + 1; l < targetLine; l++) {
      outLines.push(initialLines[l] ?? '');
    }

    openLine = (initialLines[targetLine] ?? '').slice(0, clampedTargetCol);
    hasOpenLine = true;
    curLine = targetLine;
    curCol = clampedTargetCol;
  };

  for (const op of sortedOps) {
    if (op.noop) continue;

    if (op.action === 'remove') {
      const sLine = op.startLine;
      const eLine = Math.max(sLine, Math.min(op.endLine, totalLines - 1));
      const firstLineLen = (initialLines[sLine] ?? '').length;
      const lastLineLen = (initialLines[eLine] ?? '').length;
      const sCol = Math.min(Math.max(0, op.startCol), firstLineLen);
      const eCol =
        sLine === eLine
          ? Math.max(sCol, Math.min(Math.max(0, op.endCol), firstLineLen))
          : Math.min(Math.max(0, op.endCol), lastLineLen);

      if (sLine === eLine && sCol === eCol) continue;
      advanceTo(sLine, sCol);
      curLine = eLine;
      curCol = eCol;
      mutated = true;
    } else {
      const text = op.change.text;
      if (!text) continue;
      const sLine = op.startLine;
      const sCol = Math.min(
        Math.max(0, op.startCol),
        (initialLines[sLine] ?? '').length,
      );

      if (
        sLine > curLine ||
        (sLine === curLine && sCol > curCol) ||
        !hasOpenLine
      ) {
        advanceTo(sLine, sCol);
      }

      if (
        LineSpanMatcher.matchesAt(initialLines, curLine, curCol, text) !== null
      ) {
        continue;
      }

      if (text.indexOf('\n') === -1) {
        openLine += text;
      } else {
        const parts = text.split('\n');
        outLines.push(openLine + (parts[0] ?? ''));
        for (let i = 1; i < parts.length - 1; i++) {
          outLines.push(parts[i] ?? '');
        }
        openLine = parts[parts.length - 1] ?? '';
      }
      mutated = true;
    }
  }

  if (!mutated) {
    return { lines: [...initialLines], mutated: false };
  }

  if (curLine < totalLines) {
    if (hasOpenLine) {
      outLines.push(openLine + (initialLines[curLine] ?? '').slice(curCol));
      curLine++;
    }
    for (let l = curLine; l < totalLines; l++) {
      outLines.push(initialLines[l] ?? '');
    }
  }

  return { lines: outLines, mutated: true };
}

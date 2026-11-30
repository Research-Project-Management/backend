/**
 * Pure, side-effect-free engine for relocating, ordering, and splicing
 * inline TrackChange batches across document lines in O(L + K log K).
 */

import {
  AnchorRelocator,
  LineSpanMatcher,
  SourceLineIndex,
} from './anchor-relocator.domain';
import { type ChangeType, TrackChange } from './change.domain';
import {
  type PrimitivePatchAction,
  type ResolvedPieceOp,
  buildPieceWiseLines,
  canExecutePieceWiseStream,
} from './piece-wise-builder';
import { StaleAnchorError } from './review.errors';
import { TextRange, type TextRangeProps } from './text-range.domain';

export type ReviewDecision = 'accept' | 'reject';

export interface PatchResult {
  lines: string[];
  mutated: boolean;
}

export type StaleSkipReason =
  | 'not-found'
  | 'ambiguous'
  | 'unanchored-cold-insert'
  | 'group-peer-stale';

export interface SkippedStaleChange {
  readonly id: string;
  readonly groupId: string | null;
  readonly reason: StaleSkipReason;
}

export interface BatchPatchOutcome {
  readonly lines: string[];
  readonly mutated: boolean;
  readonly appliedIds: string[];
  readonly skippedStale: SkippedStaleChange[];
}

function assertNever(value: never): never {
  throw new Error(`Unhandled discriminated union member: ${JSON.stringify(value)}`);
}

function resolvePrimitiveAction(
  decision: ReviewDecision,
  changeType: ChangeType,
): PrimitivePatchAction {
  switch (decision) {
    case 'accept':
      return changeType === 'delete' ? 'remove' : 'insert';
    case 'reject':
      return changeType === 'insert' ? 'remove' : 'insert';
    default:
      return assertNever(decision);
  }
}

function isShiftedColdInsert(
  initialLines: readonly string[],
  change: TrackChange,
  currentDocRev?: number,
): boolean {
  const { startLine, startCol } = change.range;
  if (startLine < 0 || startLine >= initialLines.length) return true;
  const line = initialLines[startLine] ?? '';
  if (startCol < 0 || startCol > line.length) return true;
  if (
    currentDocRev !== undefined &&
    change.baseDocRev !== null &&
    change.baseDocRev < currentDocRev
  ) {
    return LineSpanMatcher.matchesAt(initialLines, startLine, startCol, change.text) === null;
  }
  return false;
}

export class LinePatcher {
  public static findUniqueAnchoredRange(
    sourceLines: readonly string[],
    range: TextRange | TextRangeProps,
    expectedText: string,
  ): TextRangeProps | null {
    const res = AnchorRelocator.relocate(sourceLines, range, expectedText);
    return res.status === 'matched' ? res.range : null;
  }

  private static clampLineIndex(rawLine: number, linesLength: number): number {
    return linesLength <= 0 ? 0 : Math.max(0, Math.min(rawLine, linesLength - 1));
  }

  private static spliceRemoveInPlace(
    lines: string[],
    rangeInput: TextRange | TextRangeProps,
  ): boolean {
    if (lines.length === 0) return false;
    const range = rangeInput instanceof TextRange ? rangeInput : TextRange.create(rangeInput);
    if (range.startLine >= lines.length || range.startLine < 0) return false;

    const startLine = LinePatcher.clampLineIndex(range.startLine, lines.length);
    const endLine = Math.max(startLine, LinePatcher.clampLineIndex(range.endLine, lines.length));
    const startCol = Math.max(0, range.startCol);
    const endCol = Math.max(0, range.endCol);

    if (startLine === endLine) {
      const line = lines[startLine] ?? '';
      const sc = Math.min(startCol, line.length);
      const ec = Math.max(sc, Math.min(endCol, line.length));
      if (sc === ec) return false;
      lines[startLine] = line.slice(0, sc) + line.slice(ec);
      return true;
    }

    const firstLine = lines[startLine] ?? '';
    const lastLine = lines[endLine] ?? '';
    const first = firstLine.slice(0, Math.min(startCol, firstLine.length));
    const last = lastLine.slice(Math.min(endCol, lastLine.length));
    lines.splice(startLine, endLine - startLine + 1, first + last);
    return true;
  }

  private static spliceInsertInPlace(
    lines: string[],
    rangeInput: TextRange | TextRangeProps,
    textToInsert: string,
  ): void {
    const range = rangeInput instanceof TextRange ? rangeInput : TextRange.create(rangeInput);
    const rawStartLine = Math.max(0, range.startLine);
    const startCol = Math.max(0, range.startCol);

    while (rawStartLine >= lines.length) lines.push('');
    const startLine = Math.max(0, Math.min(rawStartLine, lines.length - 1));
    const currentLine = lines[startLine] ?? '';
    const clampedCol = Math.min(startCol, currentLine.length);
    const prefix = currentLine.slice(0, clampedCol);
    const suffix = currentLine.slice(clampedCol);

    if (!textToInsert.includes('\n')) {
      lines[startLine] = prefix + textToInsert + suffix;
      return;
    }
    const insertedLines = textToInsert.split('\n');
    const newFirstLine = prefix + (insertedLines[0] ?? '');
    const newLastLine = (insertedLines[insertedLines.length - 1] ?? '') + suffix;
    lines.splice(startLine, 1, newFirstLine, ...insertedLines.slice(1, -1), newLastLine);
  }

  public static removeRange(
    sourceLines: readonly string[],
    rangeInput: TextRange | TextRangeProps,
  ): string[] {
    const lines = [...sourceLines];
    LinePatcher.spliceRemoveInPlace(lines, rangeInput);
    return lines;
  }

  public static insertRange(
    sourceLines: readonly string[],
    rangeInput: TextRange | TextRangeProps,
    textToInsert: string,
  ): string[] {
    const lines = [...sourceLines];
    LinePatcher.spliceInsertInPlace(lines, rangeInput, textToInsert);
    return lines;
  }

  private static applyFallbackBottomUp(
    initialLines: readonly string[],
    surviving: readonly TrackChange[],
    decision: ReviewDecision,
    strictMode: boolean,
    skippedById: Map<string, SkippedStaleChange>,
  ): { lines: string[]; mutated: boolean; appliedIds: string[] } {
    const ordered = LinePatcher.sortChangesBottomUp(surviving, decision);
    const workingLines = [...initialLines];
    const appliedIds: string[] = [];
    let mutated = false;

    for (const change of ordered) {
      let stepMutated = false;
      const action = resolvePrimitiveAction(decision, change.type);
      if (action === 'insert') {
        if (change.text) {
          const idx = LinePatcher.clampLineIndex(change.range.startLine, workingLines.length);
          if (LineSpanMatcher.matchesAt(workingLines, idx, change.range.startCol, change.text) === null) {
            LinePatcher.spliceInsertInPlace(workingLines, change.range, change.text);
            stepMutated = true;
          }
        }
      } else if (!change.text) {
        if (
          decision === 'accept' ||
          change.range.startLine !== change.range.endLine ||
          change.range.startCol !== change.range.endCol
        ) {
          stepMutated = LinePatcher.spliceRemoveInPlace(workingLines, change.range);
        }
      } else {
        const idx = LinePatcher.clampLineIndex(change.range.startLine, workingLines.length);
        const direct = LineSpanMatcher.matchesAt(workingLines, idx, change.range.startCol, change.text);
        if (direct) {
          stepMutated = LinePatcher.spliceRemoveInPlace(workingLines, direct);
        } else {
          const res = AnchorRelocator.relocate(workingLines, change.range, change.text);
          if (res.status !== 'matched') {
            if (decision === 'accept') {
              if (strictMode) throw new StaleAnchorError(change.id);
              skippedById.set(change.id, { id: change.id, groupId: change.groupId, reason: 'not-found' });
              continue;
            }
          } else {
            stepMutated = LinePatcher.spliceRemoveInPlace(workingLines, res.range);
          }
        }
      }
      appliedIds.push(change.id);
      if (stepMutated) mutated = true;
    }

    return { lines: workingLines, mutated, appliedIds };
  }

  private static executeDecisionEngine(
    initialLines: readonly string[],
    changes: readonly TrackChange[],
    decision: ReviewDecision,
    yjsResolvedRanges: ReadonlyMap<string, TextRangeProps> | undefined,
    currentDocRev: number | undefined,
    strictMode: boolean,
  ): BatchPatchOutcome {
    if (changes.length === 0) {
      return { lines: [...initialLines], mutated: false, appliedIds: [], skippedStale: [] };
    }

    const sourceIndex = SourceLineIndex.forLines(initialLines);
    if (changes.length >= 4 && initialLines.length >= 128) {
      const distantTargets: string[] = [];
      for (let i = 0; i < changes.length; i++) {
        const chg = changes[i];
        if (
          chg.text.length > 0 &&
          !yjsResolvedRanges?.has(chg.id) &&
          resolvePrimitiveAction(decision, chg.type) === 'remove'
        ) {
          const clamped = LinePatcher.clampLineIndex(chg.range.startLine, initialLines.length);
          if (LineSpanMatcher.matchesAt(initialLines, clamped, chg.range.startCol, chg.text) === null) {
            distantTargets.push(chg.text);
          }
        }
      }
      if (distantTargets.length >= 2) {
        sourceIndex.preindexBatchTargets(distantTargets);
      }
    }
    const relocatedGroupCoords = new Map<string, { startLine: number; startCol: number }>();
    const failedGroupIds = new Set<string>();
    const skippedById = new Map<string, SkippedStaleChange>();
    const stage1: Array<{
      change: TrackChange;
      range: TextRangeProps;
      hasDirectAnchor: boolean;
      resolvedNoop?: boolean;
    }> = [];

    const recordStale = (change: TrackChange, reason: StaleSkipReason) => {
      if (strictMode) throw new StaleAnchorError(change.id);
      skippedById.set(change.id, { id: change.id, groupId: change.groupId, reason });
      if (change.groupId) failedGroupIds.add(change.groupId);
    };

    for (const rawChange of changes) {
      const action = resolvePrimitiveAction(decision, rawChange.type);
      const yjsRange = yjsResolvedRanges?.get(rawChange.id);

      if (yjsRange !== undefined) {
        if (action === 'remove' && rawChange.text.length > 0) {
          const idx = LinePatcher.clampLineIndex(yjsRange.startLine, initialLines.length);
          const direct = LineSpanMatcher.matchesAt(initialLines, idx, yjsRange.startCol, rawChange.text);
          const rel = direct ? null : AnchorRelocator.relocate(initialLines, yjsRange, rawChange.text, sourceIndex);
          const verified = direct ?? (rel?.status === 'matched' ? rel.range : null);
          if (verified) {
            if (rawChange.groupId) {
              relocatedGroupCoords.set(rawChange.groupId, { startLine: verified.startLine, startCol: verified.startCol });
            }
            stage1.push({ change: rawChange, range: verified, hasDirectAnchor: true });
          } else if (decision === 'accept') {
            recordStale(rawChange, 'not-found');
          } else {
            if (rawChange.groupId && !relocatedGroupCoords.has(rawChange.groupId)) {
              relocatedGroupCoords.set(rawChange.groupId, { startLine: yjsRange.startLine, startCol: yjsRange.startCol });
            }
            stage1.push({ change: rawChange, range: yjsRange, hasDirectAnchor: true, resolvedNoop: true });
          }
          continue;
        }
        if (rawChange.groupId && (action === 'remove' || !relocatedGroupCoords.has(rawChange.groupId))) {
          relocatedGroupCoords.set(rawChange.groupId, { startLine: yjsRange.startLine, startCol: yjsRange.startCol });
        }
        stage1.push({ change: rawChange, range: yjsRange, hasDirectAnchor: true });
        continue;
      }

      if (action === 'remove' && rawChange.text.length > 0) {
        const res = AnchorRelocator.relocate(initialLines, rawChange.range, rawChange.text, sourceIndex);
        if (res.status === 'matched') {
          const coord = { startLine: res.range.startLine, startCol: res.range.startCol };
          if (rawChange.groupId) relocatedGroupCoords.set(rawChange.groupId, coord);
          relocatedGroupCoords.set(`coord:${rawChange.range.startLine}:${rawChange.range.startCol}`, coord);
          stage1.push({ change: rawChange, range: res.range, hasDirectAnchor: true });
        } else if (decision === 'accept') {
          recordStale(rawChange, res.status);
        } else {
          stage1.push({ change: rawChange, range: rawChange.range, hasDirectAnchor: false, resolvedNoop: true });
        }
      } else {
        stage1.push({ change: rawChange, range: rawChange.range, hasDirectAnchor: action === 'remove' });
      }
    }

    const candidates: Array<{ change: TrackChange; range: TextRangeProps; noop: boolean }> = [];
    for (const { change, range, hasDirectAnchor, resolvedNoop } of stage1) {
      if (skippedById.has(change.id)) continue;
      if (change.groupId && failedGroupIds.has(change.groupId)) {
        skippedById.set(change.id, { id: change.id, groupId: change.groupId, reason: 'group-peer-stale' });
        continue;
      }
      if (hasDirectAnchor) {
        candidates.push({ change, range, noop: Boolean(resolvedNoop) });
        continue;
      }
      if (resolvePrimitiveAction(decision, change.type) === 'insert') {
        const groupCoord =
          (change.groupId ? relocatedGroupCoords.get(change.groupId) : undefined) ??
          relocatedGroupCoords.get(`coord:${range.startLine}:${range.startCol}`);
        if (groupCoord) {
          candidates.push({
            change,
            range: {
              startLine: groupCoord.startLine,
              startCol: groupCoord.startCol,
              endLine: groupCoord.startLine,
              endCol: groupCoord.startCol,
            },
            noop: false,
          });
          continue;
        }
        if (decision === 'accept' && !change.groupId && isShiftedColdInsert(initialLines, change, currentDocRev)) {
          recordStale(change, 'unanchored-cold-insert');
          continue;
        }
      }
      candidates.push({ change, range, noop: Boolean(resolvedNoop) });
    }

    const surviving =
      failedGroupIds.size > 0
        ? candidates.filter(({ change }) => {
            if (change.groupId && failedGroupIds.has(change.groupId)) {
              if (!skippedById.has(change.id)) {
                skippedById.set(change.id, { id: change.id, groupId: change.groupId, reason: 'group-peer-stale' });
              }
              return false;
            }
            return true;
          })
        : candidates;

    const ops: ResolvedPieceOp[] = surviving.map(({ change, range, noop }) => {
      const action = resolvePrimitiveAction(decision, change.type);
      const isZeroLenRejectEmpty =
        action === 'remove' &&
        decision === 'reject' &&
        !change.text &&
        range.startLine === range.endLine &&
        range.startCol === range.endCol;
      return {
        change,
        action,
        startLine: range.startLine,
        startCol: range.startCol,
        endLine: range.endLine,
        endCol: range.endCol,
        noop: noop || isZeroLenRejectEmpty || (action === 'insert' && !change.text),
      };
    });

    const sortedTopDown = [...ops].sort((a, b) => {
      if (a.startLine !== b.startLine) return a.startLine - b.startLine;
      if (a.startCol !== b.startCol) return a.startCol - b.startCol;
      if (a.action === b.action) return 0;
      return a.action === 'remove' ? -1 : 1;
    });

    if (canExecutePieceWiseStream(sortedTopDown, initialLines.length)) {
      const built = buildPieceWiseLines(initialLines, sortedTopDown);
      return {
        lines: built.lines,
        mutated: built.mutated,
        appliedIds: sortedTopDown.map((op) => op.change.id),
        skippedStale: Array.from(skippedById.values()),
      };
    }

    const fallback = LinePatcher.applyFallbackBottomUp(
      initialLines,
      surviving.map((s) => (s.range === s.change.range ? s.change : s.change.withRange(s.range))),
      decision,
      strictMode,
      skippedById,
    );
    return {
      lines: fallback.lines,
      mutated: fallback.mutated,
      appliedIds: fallback.appliedIds,
      skippedStale: Array.from(skippedById.values()),
    };
  }

  public static applyDecisionBatch(
    initialLines: readonly string[],
    changes: readonly TrackChange[],
    decision: ReviewDecision,
    yjsResolvedRanges?: ReadonlyMap<string, TextRangeProps>,
    currentDocRev?: number,
  ): PatchResult {
    const res = LinePatcher.executeDecisionEngine(
      initialLines,
      changes,
      decision,
      yjsResolvedRanges,
      currentDocRev,
      true,
    );
    return { lines: res.lines, mutated: res.mutated };
  }

  public static applyDecisionBatchPartial(
    initialLines: readonly string[],
    changes: readonly TrackChange[],
    decision: ReviewDecision,
    yjsResolvedRanges?: ReadonlyMap<string, TextRangeProps>,
    currentDocRev?: number,
  ): BatchPatchOutcome {
    return LinePatcher.executeDecisionEngine(
      initialLines,
      changes,
      decision,
      yjsResolvedRanges,
      currentDocRev,
      false,
    );
  }

  public static computeAcceptedPatch(
    sourceLines: readonly string[],
    change: TrackChange,
  ): PatchResult {
    return LinePatcher.applyDecisionBatch(sourceLines, [change], 'accept');
  }

  public static computeRejectedPatch(
    sourceLines: readonly string[],
    change: TrackChange,
  ): PatchResult {
    return LinePatcher.applyDecisionBatch(sourceLines, [change], 'reject');
  }

  public static sortChangesBottomUp(
    changes: readonly TrackChange[],
    decision: ReviewDecision = 'accept',
  ): TrackChange[] {
    return [...changes].sort((a, b) => {
      if (b.range.startLine !== a.range.startLine) return b.range.startLine - a.range.startLine;
      if (b.range.startCol !== a.range.startCol) return b.range.startCol - a.range.startCol;
      const actA = resolvePrimitiveAction(decision, a.type);
      const actB = resolvePrimitiveAction(decision, b.type);
      if (actA === actB) return 0;
      return actA === 'remove' ? -1 : 1;
    });
  }
}

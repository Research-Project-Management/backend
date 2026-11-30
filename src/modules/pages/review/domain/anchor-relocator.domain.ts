/**
 * Pure Chain of Responsibility + GoF Flyweight (`SourceLineIndex`) relocating
 * stale TrackChange coordinates across concurrent document edits in O(L + K).
 */

import {
  LINE_AMBIGUOUS,
  SourceLineIndex,
} from './source-line.index';
import { TextRange, type TextRangeProps } from './text-range.domain';

export { SourceLineIndex };

export type AnchorMatchRuleName =
  | 'exact-span'
  | 'exact-start-coord'
  | 'neighborhood-window'
  | 'document-wide-unique';

export type AnchorResolution =
  | {
      readonly status: 'matched';
      readonly range: TextRangeProps;
      readonly rule: AnchorMatchRuleName;
    }
  | {
      readonly status: 'ambiguous';
      readonly rule: 'neighborhood-window' | 'document-wide-unique';
    }
  | {
      readonly status: 'not-found';
    };

export interface AnchorRelocationContext {
  readonly sourceLines: readonly string[];
  readonly range: TextRange | TextRangeProps;
  readonly expectedText: string;
  readonly parts: readonly string[];
  readonly clampedStartLine: number;
  readonly startCol: number;
  readonly sourceIndex?: SourceLineIndex;
}

export class LineSpanMatcher {
  public static matchesAt(
    sourceLines: readonly string[],
    lineIdx: number,
    startCol: number,
    expectedText: string,
    preSplitParts?: readonly string[],
  ): TextRangeProps | null {
    if (!expectedText || lineIdx < 0 || lineIdx >= sourceLines.length) {
      return null;
    }
    const currentLine = sourceLines[lineIdx] ?? '';
    const clampedCol = Math.max(0, Math.min(startCol, currentLine.length));

    if (!preSplitParts && expectedText.indexOf('\n') === -1) {
      if (!currentLine.startsWith(expectedText, clampedCol)) {
        return null;
      }
      return {
        startLine: lineIdx,
        startCol: clampedCol,
        endLine: lineIdx,
        endCol: clampedCol + expectedText.length,
      };
    }

    const parts = preSplitParts ?? expectedText.split('\n');

    if (parts.length === 1) {
      if (!currentLine.startsWith(expectedText, clampedCol)) {
        return null;
      }
      return {
        startLine: lineIdx,
        startCol: clampedCol,
        endLine: lineIdx,
        endCol: clampedCol + expectedText.length,
      };
    }

    const endLine = lineIdx + parts.length - 1;
    if (endLine >= sourceLines.length) return null;
    const firstPart = parts[0] ?? '';
    if (
      currentLine.length - clampedCol !== firstPart.length ||
      !currentLine.startsWith(firstPart, clampedCol)
    ) {
      return null;
    }
    for (let i = 1; i < parts.length - 1; i++) {
      if ((sourceLines[lineIdx + i] ?? '') !== parts[i]) return null;
    }
    const lastPart = parts[parts.length - 1] ?? '';
    if (!(sourceLines[endLine] ?? '').startsWith(lastPart)) return null;

    return {
      startLine: lineIdx,
      startCol: clampedCol,
      endLine,
      endCol: lastPart.length,
    };
  }
}

export abstract class AnchorMatchRule {
  private nextRule: AnchorMatchRule | null = null;

  public setNext(next: AnchorMatchRule): AnchorMatchRule {
    this.nextRule = next;
    return next;
  }

  public resolve(ctx: AnchorRelocationContext): AnchorResolution {
    const outcome = this.evaluate(ctx);
    if (outcome !== null) return outcome;
    return this.nextRule ? this.nextRule.resolve(ctx) : { status: 'not-found' };
  }

  protected abstract evaluate(ctx: AnchorRelocationContext): AnchorResolution | null;
}

export class ExactSpanMatchRule extends AnchorMatchRule {
  protected evaluate(ctx: AnchorRelocationContext): AnchorResolution | null {
    const lineDelta = Math.max(0, ctx.range.endLine - ctx.range.startLine);
    const expectedEndLine = Math.min(
      ctx.sourceLines.length - 1,
      ctx.clampedStartLine + lineDelta,
    );
    const matched = LineSpanMatcher.matchesAt(
      ctx.sourceLines,
      ctx.clampedStartLine,
      ctx.startCol,
      ctx.expectedText,
      ctx.parts,
    );
    if (
      matched &&
      matched.endLine === expectedEndLine &&
      matched.endCol === ctx.range.endCol
    ) {
      return { status: 'matched', range: matched, rule: 'exact-span' };
    }
    return null;
  }
}

export class ExactStartCoordMatchRule extends AnchorMatchRule {
  protected evaluate(ctx: AnchorRelocationContext): AnchorResolution | null {
    const matched = LineSpanMatcher.matchesAt(
      ctx.sourceLines,
      ctx.clampedStartLine,
      ctx.startCol,
      ctx.expectedText,
      ctx.parts,
    );
    return matched
      ? { status: 'matched', range: matched, rule: 'exact-start-coord' }
      : null;
  }
}

export class NeighborhoodWindowMatchRule extends AnchorMatchRule {
  constructor(private readonly windowRadius: number = 5) {
    super();
  }

  protected evaluate(ctx: AnchorRelocationContext): AnchorResolution | null {
    const inferredLineDelta = Math.max(0, ctx.parts.length - 1);
    const matches: TextRangeProps[] = [];

    for (let delta = -this.windowRadius; delta <= this.windowRadius; delta++) {
      const candLine = ctx.clampedStartLine + delta;
      if (candLine < 0 || candLine + inferredLineDelta >= ctx.sourceLines.length) {
        continue;
      }

      if (ctx.parts.length === 1) {
        const line = ctx.sourceLines[candLine] ?? '';
        const idx = line.indexOf(ctx.expectedText);
        if (idx < 0) continue;
        if (line.indexOf(ctx.expectedText, idx + 1) >= 0) {
          return { status: 'ambiguous', rule: 'neighborhood-window' };
        }
        const shifted = LineSpanMatcher.matchesAt(
          ctx.sourceLines,
          candLine,
          idx,
          ctx.expectedText,
          ctx.parts,
        );
        if (shifted) matches.push(shifted);
        continue;
      }

      if (delta !== 0) {
        const atSameCol = LineSpanMatcher.matchesAt(
          ctx.sourceLines,
          candLine,
          ctx.startCol,
          ctx.expectedText,
          ctx.parts,
        );
        if (atSameCol) matches.push(atSameCol);
      }
    }

    if (matches.length === 1) {
      return { status: 'matched', range: matches[0], rule: 'neighborhood-window' };
    }
    return matches.length > 1
      ? { status: 'ambiguous', rule: 'neighborhood-window' }
      : null;
  }
}

export class DocumentWideUniqueMatchRule extends AnchorMatchRule {
  private verifySingleLineCandidate(
    ctx: AnchorRelocationContext,
    candLine: number,
  ): AnchorResolution | null {
    if (candLine < 0 || candLine >= ctx.sourceLines.length) return null;
    const line = ctx.sourceLines[candLine] ?? '';
    const idx = line.indexOf(ctx.expectedText);
    if (idx < 0) return null;
    if (line.indexOf(ctx.expectedText, idx + 1) >= 0) {
      return { status: 'ambiguous', rule: 'document-wide-unique' };
    }
    const matched = LineSpanMatcher.matchesAt(
      ctx.sourceLines,
      candLine,
      idx,
      ctx.expectedText,
      ctx.parts,
    );
    return matched
      ? { status: 'matched', range: matched, rule: 'document-wide-unique' }
      : null;
  }

  private verifyMultiLineCandidate(
    ctx: AnchorRelocationContext,
    candLine: number,
    maxStart: number,
  ): AnchorResolution | null {
    if (candLine < 0 || candLine > maxStart) return null;
    const line = ctx.sourceLines[candLine] ?? '';
    const candCol = line.length - ctx.parts[0].length;
    if (candCol < 0) return null;
    const matched = LineSpanMatcher.matchesAt(
      ctx.sourceLines,
      candLine,
      candCol,
      ctx.expectedText,
      ctx.parts,
    );
    return matched
      ? { status: 'matched', range: matched, rule: 'document-wide-unique' }
      : null;
  }

  protected evaluate(ctx: AnchorRelocationContext): AnchorResolution | null {
    const inferredLineDelta = Math.max(0, ctx.parts.length - 1);
    const maxStart = ctx.sourceLines.length - 1 - inferredLineDelta;
    if (maxStart < 0) return null;

    const index = ctx.sourceIndex ?? SourceLineIndex.forLines(ctx.sourceLines);

    if (ctx.parts.length >= 3) {
      for (let i = 1; i < ctx.parts.length - 1; i++) {
        const midMatch = index.getExactLineMatch(ctx.parts[i]);
        if (midMatch === undefined) return null;
        if (midMatch >= 0) {
          return this.verifyMultiLineCandidate(ctx, midMatch - i, maxStart);
        }
      }
    }

    if (ctx.parts.length === 1) {
      if (ctx.expectedText.length > index.maxLineLength) return null;
      const fullScan = index.findViaFullText(ctx.expectedText);
      if (fullScan.kind === 'none') return null;
      if (fullScan.kind === 'ambiguous') {
        return { status: 'ambiguous', rule: 'document-wide-unique' };
      }
      if (fullScan.kind === 'unique') {
        return this.verifySingleLineCandidate(ctx, fullScan.line);
      }
      const exactHit = index.getExactLineMatch(ctx.expectedText);
      if (exactHit === LINE_AMBIGUOUS) {
        return { status: 'ambiguous', rule: 'document-wide-unique' };
      }
    }

    const fullScan = index.findViaFullText(ctx.expectedText);
    if (fullScan.kind === 'none') return null;
    if (fullScan.kind === 'ambiguous') {
      return { status: 'ambiguous', rule: 'document-wide-unique' };
    }
    if (fullScan.kind === 'unique') {
      const matched = LineSpanMatcher.matchesAt(
        ctx.sourceLines,
        fullScan.line,
        fullScan.col,
        ctx.expectedText,
        ctx.parts,
      );
      return matched
        ? { status: 'matched', range: matched, rule: 'document-wide-unique' }
        : null;
    }

    const globalMatches: TextRangeProps[] = [];
    for (let candLine = 0; candLine <= maxStart; candLine++) {
      const line = ctx.sourceLines[candLine] ?? '';
      if (ctx.parts.length === 1) {
        const idx = line.indexOf(ctx.expectedText);
        if (idx < 0) continue;
        if (line.indexOf(ctx.expectedText, idx + 1) >= 0) {
          return { status: 'ambiguous', rule: 'document-wide-unique' };
        }
        const matched = LineSpanMatcher.matchesAt(ctx.sourceLines, candLine, idx, ctx.expectedText, ctx.parts);
        if (matched) globalMatches.push(matched);
      } else {
        const candCol = line.length - ctx.parts[0].length;
        if (candCol < 0) continue;
        const matched = LineSpanMatcher.matchesAt(ctx.sourceLines, candLine, candCol, ctx.expectedText, ctx.parts);
        if (matched) globalMatches.push(matched);
      }
      if (globalMatches.length > 1) {
        return { status: 'ambiguous', rule: 'document-wide-unique' };
      }
    }
    return globalMatches.length === 1
      ? { status: 'matched', range: globalMatches[0], rule: 'document-wide-unique' }
      : null;
  }
}

export class AnchorRelocator {
  private static readonly DEFAULT_CHAIN: AnchorMatchRule = (() => {
    const head = new ExactSpanMatchRule();
    head
      .setNext(new ExactStartCoordMatchRule())
      .setNext(new NeighborhoodWindowMatchRule())
      .setNext(new DocumentWideUniqueMatchRule());
    return head;
  })();

  public static relocate(
    sourceLines: readonly string[],
    range: TextRange | TextRangeProps,
    expectedText: string,
    sourceIndex?: SourceLineIndex,
  ): AnchorResolution {
    if (!expectedText || sourceLines.length === 0) {
      return { status: 'not-found' };
    }
    const parts =
      expectedText.indexOf('\n') === -1 ? [expectedText] : expectedText.split('\n');
    const clampedStartLine = Math.max(
      0,
      Math.min(range.startLine, sourceLines.length - 1),
    );
    return AnchorRelocator.DEFAULT_CHAIN.resolve({
      sourceLines,
      range,
      expectedText,
      parts,
      clampedStartLine,
      startCol: Math.max(0, range.startCol),
      sourceIndex: sourceIndex ?? SourceLineIndex.forLines(sourceLines),
    });
  }
}

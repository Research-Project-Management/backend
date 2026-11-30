/**
 * modules/pages/docstore/domain/text-replace.ts
 * Pure ReDoS-safe pattern compiler, bounded line scanner, and search/replace engine.
 */

import { InvalidSearchPatternError } from './doc.errors';

export interface ReplaceOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
}

export interface BoundedLineMatch {
  readonly line: number;
  readonly text: string;
  readonly matchStart: number;
  readonly matchEnd: number;
  readonly snippet: string;
}

const MAX_QUERY_LENGTH = 500;
const MAX_QUANTIFIER_BOUND = 100;
const DEFAULT_SNIPPET_RADIUS = 120;
const MAX_INLINE_LINE_CHARS = 280;
const LONG_LINE_WINDOW_CHARS = 65_536;
const LONG_LINE_OVERLAP_CHARS = 512;
const MAX_LINE_SCAN_STEPS = 4_096;

interface AtomMask {
  readonly ascii: Uint8Array;
  readonly nonAscii: boolean;
  readonly optional: boolean;
  readonly repeating: boolean;
  readonly isDotWildcard: boolean;
}

interface GroupFrame {
  hasRepeatingQuantifier: boolean;
  branches: AtomMask[][];
  currentBranch: AtomMask[];
  unboundedWildcardCount: number;
}

const createEmptyMask = (): Uint8Array => new Uint8Array(128);

function setCharInMask(mask: Uint8Array, code: number, caseSensitive: boolean): void {
  if (code < 0 || code >= 128) return;
  mask[code] = 1;
  if (!caseSensitive) {
    if (code >= 65 && code <= 90) mask[code + 32] = 1;
    else if (code >= 97 && code <= 122) mask[code - 32] = 1;
  }
}

function buildDotMask(): { ascii: Uint8Array; nonAscii: boolean } {
  const ascii = createEmptyMask();
  ascii.fill(1);
  ascii[10] = 0;
  ascii[13] = 0;
  return { ascii, nonAscii: true };
}

function buildEscapeMask(
  esc: string,
  caseSensitive: boolean,
): { ascii: Uint8Array; nonAscii: boolean } {
  const ascii = createEmptyMask();
  if (esc === 'd') {
    for (let c = 48; c <= 57; c++) ascii[c] = 1;
    return { ascii, nonAscii: false };
  }
  if (esc === 'w') {
    for (let c = 48; c <= 57; c++) ascii[c] = 1;
    for (let c = 65; c <= 90; c++) ascii[c] = 1;
    for (let c = 97; c <= 122; c++) ascii[c] = 1;
    ascii[95] = 1;
    return { ascii, nonAscii: false };
  }
  if (esc === 's') {
    for (const c of [9, 10, 11, 12, 13, 32]) ascii[c] = 1;
    return { ascii, nonAscii: true };
  }
  if (esc === 'D' || esc === 'W' || esc === 'S') {
    const pos = buildEscapeMask(esc.toLowerCase(), true);
    for (let i = 0; i < 128; i++) ascii[i] = pos.ascii[i] ? 0 : 1;
    return { ascii, nonAscii: true };
  }
  const code = esc.charCodeAt(0);
  if (code < 128) {
    setCharInMask(ascii, code, caseSensitive);
    return { ascii, nonAscii: false };
  }
  return { ascii, nonAscii: true };
}

function parseCharClass(
  pattern: string,
  openBracketIdx: number,
  caseSensitive: boolean,
): { endIdx: number; ascii: Uint8Array; nonAscii: boolean; matchesAll: boolean } {
  let idx = openBracketIdx + 1;
  let negated = false;
  if (idx < pattern.length && pattern[idx] === '^') {
    negated = true;
    idx++;
  }
  const ascii = createEmptyMask();
  let nonAscii = false;
  let prevCode = -1;
  let closed = false;

  while (idx < pattern.length) {
    const ch = pattern[idx];
    if (ch === ']' && idx > openBracketIdx + (negated ? 2 : 1)) {
      closed = true;
      break;
    }
    if (ch === '\\') {
      if (++idx >= pattern.length) break;
      const esc = buildEscapeMask(pattern[idx], caseSensitive);
      for (let k = 0; k < 128; k++) if (esc.ascii[k]) ascii[k] = 1;
      if (esc.nonAscii) nonAscii = true;
      prevCode = -1;
      idx++;
      continue;
    }
    if (ch === '-' && prevCode >= 0 && idx + 1 < pattern.length && pattern[idx + 1] !== ']') {
      idx++;
      const endCh = pattern[idx] === '\\' && idx + 1 < pattern.length ? pattern[++idx] : pattern[idx];
      const endCode = endCh.charCodeAt(0);
      for (let c = Math.min(prevCode, endCode); c <= Math.max(prevCode, endCode); c++) {
        if (c < 128) setCharInMask(ascii, c, caseSensitive);
        else nonAscii = true;
      }
      prevCode = -1;
      idx++;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 128) setCharInMask(ascii, code, caseSensitive);
    else nonAscii = true;
    prevCode = code;
    idx++;
  }

  if (!closed) throw new InvalidSearchPatternError('Unclosed character class in regular expression');
  if (negated) {
    for (let i = 0; i < 128; i++) ascii[i] = ascii[i] ? 0 : 1;
    nonAscii = true;
  }
  let setCount = 0;
  for (let i = 0; i < 128; i++) if (ascii[i]) setCount++;
  return { endIdx: idx, ascii, nonAscii, matchesAll: setCount >= 126 && nonAscii };
}

function masksOverlap(
  a: { ascii: Uint8Array; nonAscii: boolean },
  b: { ascii: Uint8Array; nonAscii: boolean },
): boolean {
  if (a.nonAscii && b.nonAscii) return true;
  for (let i = 0; i < 128; i++) if (a.ascii[i] && b.ascii[i]) return true;
  return false;
}

function computeBranchLeadMask(branch: readonly AtomMask[]): {
  ascii: Uint8Array;
  nonAscii: boolean;
  canMatchEmpty: boolean;
} {
  const ascii = createEmptyMask();
  let nonAscii = false;
  let canMatchEmpty = true;
  for (const atom of branch) {
    for (let i = 0; i < 128; i++) if (atom.ascii[i]) ascii[i] = 1;
    if (atom.nonAscii) nonAscii = true;
    if (!atom.optional) {
      canMatchEmpty = false;
      break;
    }
  }
  return { ascii, nonAscii, canMatchEmpty };
}

function readQuantifier(
  pattern: string,
  pos: number,
): { nextPos: number; optional: boolean; repeating: boolean } | null {
  if (pos >= pattern.length) return null;
  const ch = pattern[pos];
  let nextPos = pos;
  let optional = false;
  let repeating = false;

  if (ch === '*') {
    nextPos = pos + 1;
    optional = true;
    repeating = true;
  } else if (ch === '+') {
    nextPos = pos + 1;
    repeating = true;
  } else if (ch === '?') {
    nextPos = pos + 1;
    optional = true;
  } else if (ch === '{') {
    const braceMatch = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
    if (!braceMatch) return null;
    const min = Number(braceMatch[1]);
    const max = braceMatch[0].includes(',')
      ? braceMatch[2]
        ? Number(braceMatch[2])
        : Number.POSITIVE_INFINITY
      : min;
    if (min > MAX_QUANTIFIER_BOUND || (Number.isFinite(max) && max > MAX_QUANTIFIER_BOUND)) {
      throw new InvalidSearchPatternError(
        `Bounded repetition exceeds maximum limit of ${MAX_QUANTIFIER_BOUND}`,
      );
    }
    if (max < min) throw new InvalidSearchPatternError('Invalid repetition range in regular expression');
    nextPos = pos + braceMatch[0].length;
    optional = min === 0;
    repeating = max >= 2;
  } else {
    return null;
  }

  if (nextPos < pattern.length && pattern[nextPos] === '?') nextPos++;
  return { nextPos, optional, repeating };
}

export function validateSafeRegex(pattern: string, caseSensitive: boolean = false): void {
  const stack: GroupFrame[] = [
    { hasRepeatingQuantifier: false, branches: [], currentBranch: [], unboundedWildcardCount: 0 },
  ];

  const pushAtom = (
    base: { ascii: Uint8Array; nonAscii: boolean; isDotWildcard?: boolean },
    quant: { optional: boolean; repeating: boolean } | null,
  ) => {
    const frame = stack[stack.length - 1];
    const optional = quant?.optional ?? false;
    const repeating = quant?.repeating ?? false;
    const isDotWildcard = Boolean(base.isDotWildcard && repeating);
    if (repeating) frame.hasRepeatingQuantifier = true;
    if (isDotWildcard && ++frame.unboundedWildcardCount >= 2) {
      throw new InvalidSearchPatternError(
        'Unsafe regular expression pattern with unbounded wildcard chain',
      );
    }
    const prev = frame.currentBranch[frame.currentBranch.length - 1];
    if (prev && prev.repeating && repeating && masksOverlap(prev, base)) {
      throw new InvalidSearchPatternError(
        'Unsafe regular expression pattern with adjacent overlapping quantifiers',
      );
    }
    frame.currentBranch.push({
      ascii: base.ascii,
      nonAscii: base.nonAscii,
      optional,
      repeating,
      isDotWildcard,
    });
  };

  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\') {
      if (++i >= pattern.length) {
        throw new InvalidSearchPatternError('Trailing backslash in regular expression');
      }
      const esc = pattern[i];
      if ((esc >= '1' && esc <= '9') || esc === 'k') {
        throw new InvalidSearchPatternError(
          'Backreferences are not permitted in search regular expressions',
        );
      }
      if (esc === 'b' || esc === 'B') {
        i++;
        continue;
      }
      const quant = readQuantifier(pattern, i + 1);
      pushAtom(buildEscapeMask(esc, caseSensitive), quant);
      i = quant ? quant.nextPos : i + 1;
      continue;
    }

    if (ch === '[') {
      const cls = parseCharClass(pattern, i, caseSensitive);
      const quant = readQuantifier(pattern, cls.endIdx + 1);
      pushAtom({ ascii: cls.ascii, nonAscii: cls.nonAscii, isDotWildcard: cls.matchesAll }, quant);
      i = quant ? quant.nextPos : cls.endIdx + 1;
      continue;
    }

    if (ch === '(') {
      let headerLen = 1;
      if (pattern[i + 1] === '?') {
        if (pattern.slice(i + 2).startsWith('<=') || pattern.slice(i + 2).startsWith('<!')) {
          headerLen = 4;
        } else if (pattern[i + 2] === ':' || pattern[i + 2] === '=' || pattern[i + 2] === '!') {
          headerLen = 3;
        } else if (pattern[i + 2] === '<') {
          const closeAngle = pattern.indexOf('>', i + 3);
          if (closeAngle > i + 3) headerLen = closeAngle - i + 1;
        }
      }
      stack.push({
        hasRepeatingQuantifier: false,
        branches: [],
        currentBranch: [],
        unboundedWildcardCount: 0,
      });
      i += headerLen;
      continue;
    }

    if (ch === '|') {
      const frame = stack[stack.length - 1];
      frame.branches.push(frame.currentBranch);
      frame.currentBranch = [];
      frame.unboundedWildcardCount = 0;
      i++;
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) {
        throw new InvalidSearchPatternError('Unmatched closing parenthesis in regular expression');
      }
      const completed = stack.pop()!;
      completed.branches.push(completed.currentBranch);
      const quant = readQuantifier(pattern, i + 1);
      const parent = stack[stack.length - 1];
      const groupLeads = completed.branches.map((b) => computeBranchLeadMask(b));

      if (quant?.repeating) {
        if (completed.hasRepeatingQuantifier) {
          throw new InvalidSearchPatternError(
            'Unsafe regular expression pattern with nested quantifiers',
          );
        }
        if (groupLeads.some((l) => l.canMatchEmpty)) {
          throw new InvalidSearchPatternError(
            'Unsafe regular expression pattern with nullable quantified group',
          );
        }
        for (let a = 0; a < groupLeads.length; a++) {
          for (let b = a + 1; b < groupLeads.length; b++) {
            if (masksOverlap(groupLeads[a], groupLeads[b])) {
              throw new InvalidSearchPatternError(
                'Unsafe regular expression pattern with overlapping quantified alternation',
              );
            }
          }
        }
      }
      if (completed.hasRepeatingQuantifier) parent.hasRepeatingQuantifier = true;

      const unionAscii = createEmptyMask();
      let unionNonAscii = false;
      let anyEmpty = false;
      for (const lead of groupLeads) {
        for (let k = 0; k < 128; k++) if (lead.ascii[k]) unionAscii[k] = 1;
        if (lead.nonAscii) unionNonAscii = true;
        if (lead.canMatchEmpty) anyEmpty = true;
      }
      pushAtom(
        { ascii: unionAscii, nonAscii: unionNonAscii },
        { optional: Boolean(quant?.optional || anyEmpty), repeating: Boolean(quant?.repeating) },
      );
      i = quant ? quant.nextPos : i + 1;
      continue;
    }

    if (ch === '^' || ch === '$') {
      i++;
      continue;
    }
    if (ch === '*' || ch === '+' || ch === '?') {
      throw new InvalidSearchPatternError('Nothing to repeat in regular expression');
    }
    if (ch === '.') {
      const quant = readQuantifier(pattern, i + 1);
      pushAtom({ ...buildDotMask(), isDotWildcard: true }, quant);
      i = quant ? quant.nextPos : i + 1;
      continue;
    }

    const ascii = createEmptyMask();
    const code = ch.charCodeAt(0);
    const nonAscii = code >= 128;
    if (!nonAscii) setCharInMask(ascii, code, caseSensitive);
    const quant = readQuantifier(pattern, i + 1);
    pushAtom({ ascii, nonAscii }, quant);
    i = quant ? quant.nextPos : i + 1;
  }

  if (stack.length !== 1) {
    throw new InvalidSearchPatternError('Unclosed group in regular expression');
  }
}

export function buildSearchRegex(query: string, opts: ReplaceOptions = {}): RegExp {
  if (!query) throw new InvalidSearchPatternError('Search query must not be empty');
  if (query.length > MAX_QUERY_LENGTH) {
    throw new InvalidSearchPatternError(
      `Search pattern exceeds maximum allowed length of ${MAX_QUERY_LENGTH} characters`,
    );
  }
  if (opts.useRegex) validateSafeRegex(query, Boolean(opts.caseSensitive));

  let source = opts.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (opts.wholeWord) source = `(?<![A-Za-z0-9_])(?:${source})(?![A-Za-z0-9_])`;
  const flags = opts.caseSensitive ? 'gm' : 'gim';
  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch (err: unknown) {
    throw new InvalidSearchPatternError(err instanceof Error ? err.message : String(err));
  }
  if (re.test('')) {
    throw new InvalidSearchPatternError('Search pattern must not match the empty string');
  }
  re.lastIndex = 0;
  return re;
}

export function buildBoundedMatchSnippet(
  lineStr: string,
  matchStart: number,
  matchEnd: number,
  radius: number = DEFAULT_SNIPPET_RADIUS,
): string {
  if (lineStr.length <= MAX_INLINE_LINE_CHARS) return lineStr;
  const clampedStart = Math.max(0, Math.min(matchStart, lineStr.length));
  const clampedMatchEnd = Math.max(
    clampedStart,
    Math.min(matchEnd, clampedStart + radius, lineStr.length),
  );
  const winStart = Math.max(0, clampedStart - radius);
  const winEnd = Math.min(lineStr.length, clampedMatchEnd + radius);
  return `${winStart > 0 ? '…' : ''}${lineStr.slice(winStart, winEnd)}${winEnd < lineStr.length ? '…' : ''}`;
}

export class TextPatternMatcher {
  public static scanLine(
    lineStr: string,
    lineNumber: number,
    re: RegExp,
    maxMatchesRemaining: number,
  ): { matches: BoundedLineMatch[]; hitLimit: boolean } {
    if (!lineStr || maxMatchesRemaining <= 0) return { matches: [], hitLimit: false };
    const matches: BoundedLineMatch[] = [];
    let steps = 0;

    if (lineStr.length <= LONG_LINE_WINDOW_CHARS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(lineStr)) !== null) {
        if (matches.length >= maxMatchesRemaining) return { matches, hitLimit: true };
        const matchStart = m.index;
        const matchEnd = matchStart + m[0].length;
        const bounded = buildBoundedMatchSnippet(lineStr, matchStart, matchEnd);
        matches.push({ line: lineNumber, text: bounded, matchStart, matchEnd, snippet: bounded });
        if (m[0].length === 0) re.lastIndex++;
        if (++steps >= MAX_LINE_SCAN_STEPS) break;
      }
      return { matches, hitLimit: false };
    }

    const stride = LONG_LINE_WINDOW_CHARS - LONG_LINE_OVERLAP_CHARS;
    let lastEmittedEnd = -1;
    for (let offset = 0; offset < lineStr.length; offset += stride) {
      const chunk = lineStr.slice(offset, offset + LONG_LINE_WINDOW_CHARS);
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(chunk)) !== null) {
        const globalStart = offset + m.index;
        const globalEnd = globalStart + m[0].length;
        if (globalStart < lastEmittedEnd) {
          if (m[0].length === 0) re.lastIndex++;
          continue;
        }
        if (matches.length >= maxMatchesRemaining) return { matches, hitLimit: true };
        lastEmittedEnd = Math.max(globalEnd, globalStart + 1);
        const bounded = buildBoundedMatchSnippet(lineStr, globalStart, globalEnd);
        matches.push({
          line: lineNumber,
          text: bounded,
          matchStart: globalStart,
          matchEnd: globalEnd,
          snippet: bounded,
        });
        if (m[0].length === 0) re.lastIndex++;
        if (++steps >= MAX_LINE_SCAN_STEPS) return { matches, hitLimit: true };
      }
    }
    return { matches, hitLimit: false };
  }
}

export function replaceInText(
  text: string,
  query: string,
  replaceWith: string,
  opts: ReplaceOptions = {},
): { text: string; count: number } {
  const re = buildSearchRegex(query, opts);
  let count = 0;
  const next = text.replace(re, (...args: unknown[]) => {
    count++;
    if (!opts.useRegex) return replaceWith;
    const matchedStr = typeof args[0] === 'string' ? args[0] : '';
    const lastArg = args[args.length - 1];
    const hasNamed = Boolean(lastArg) && typeof lastArg === 'object';
    const groups = args
      .slice(1, hasNamed ? -3 : -2)
      .map((g) => (typeof g === 'string' ? g : ''));
    return replaceWith.replace(/\$(\$|&|\d+)/g, (_m, g: string) => {
      if (g === '$') return '$';
      if (g === '&') return matchedStr;
      const num = Number(g);
      if (num >= 1 && num <= groups.length) return groups[num - 1] ?? '';
      if (g.length > 1) {
        const firstDigit = Number(g[0]);
        if (firstDigit >= 1 && firstDigit <= groups.length) {
          return (groups[firstDigit - 1] ?? '') + g.slice(1);
        }
      }
      return '';
    });
  });
  return { text: next, count };
}

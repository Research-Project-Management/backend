/**
 * modules/pages/clsi/domain/log-parser/tex-log-rules.ts
 * GoF Chain of Responsibility rules for TeX compilation log records (`FileLineErrorRule`,
 * `RunawayArgumentRule`, `BangErrorRule`, `LatexWarningRule`, `BadboxAndInlineBibRule`)
 * sharing a unified continuation consumer and `TexParenStackScanner`.
 */

import {
  DiagnosticItem,
  DiagnosticSeverityVo,
  type DiagnosticWarningSubtype,
  normalizeLogFilePath,
  TEX_LOG_EXT_PATTERN,
} from './diagnostic.model';
import {
  extractHighlightCommand,
  LatexErrorCatalog,
  resolveQuickFix,
} from './error.catalog';
import { TexParenStackScanner } from './tex-paren-scanner';

export const LATEX_WARNING_REGEX =
  /(?:LaTeX3?|LaTeX\s+Font|Package [\w.-]+|Class [\w.-]+)\s+Warning:\s*(.+)/i;
export const BADBOX_REGEX =
  /(?:Overfull|Underfull)\s+\\(?:hbox|vbox)\s*\([^)]*\)\s*(?:in paragraph\s*|in alignment\s*|detected\s*)?at lines?\s+(\d+)(?:--\d+)?/i;
export const FILE_LINE_ERROR_REGEX = new RegExp(
  `^(?!\\s*(?:!|(?:LaTeX3?|LaTeX\\s+Font|Package|Class)\\b))((?:[a-zA-Z]:[\\\\/]|\\/|\\.{1,2}[\\\\/])[^:!()\\r\\n]*?\\.(?:${TEX_LOG_EXT_PATTERN})|[^\\s:!()]+\\.(?:${TEX_LOG_EXT_PATTERN})):(\\d+):\\s*(.+)`,
  'i',
);
export const RUNAWAY_ARG_REGEX = /^Runaway argument\??/i;

const WARN_LINE_REGEX =
  /(?:on input line\s+(\d+)\.?|at lines?\s+(\d+)(?:--\d+)?)/i;
const INLINE_BIB_ERROR_REGEX =
  /^(?:ERROR - BibTeX subsystem:\s*(.+)|I found no \\(?:citation|bibdata|bibstyle) commands---while reading file\s+(.+)|.*---line\s+(\d+)\s+of file\s+([^\s]+))/i;
const INLINE_BIBER_WARN_REGEX = /^WARN - (.+)$/;
const ERROR_MESSAGE_HEADER_RE =
  /^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+Error:/i;

function isGenericErrorContinuationLine(nextLine: string): boolean {
  return (
    /^\s{10,}\S/.test(nextLine) &&
    !/^\s*(?:l\.\d+|See the|Type\s+H|\.\.\.)/.test(nextLine)
  );
}

function isFreshErrorBoundary(
  nextLine: string,
  allowRunawayFollowup = false,
): boolean {
  if (allowRunawayFollowup) {
    const isFollowup =
      /^!\s*(?:Paragraph ended before|File ended while scanning)/i.test(
        nextLine,
      );
    if (nextLine.startsWith('!') && !isFollowup) return true;
  } else if (nextLine.startsWith('!')) {
    return true;
  }
  return (
    FILE_LINE_ERROR_REGEX.test(nextLine) || RUNAWAY_ARG_REGEX.test(nextLine)
  );
}

interface ContinuationOptions {
  maxLookahead: number;
  initialMessage: string;
  stopOnSingleBlank?: boolean;
  stopAfterCodeLineIndentDrop?: boolean;
  stopImmediatelyOnLineNumber?: boolean;
  allowRunawayFollowup?: boolean;
}

function consumeErrorContinuation(
  ctx: TexLogRuleContext,
  options: ContinuationOptions,
) {
  const { lines, index, scanner } = ctx;
  const contextLines: string[] = [lines[index] ?? ''];
  let message = options.initialMessage;
  let errorLine: number | null = null;
  let consumedTo = index;
  let blankStreak = 0;
  let sawCodeLine = false;
  let inMessageContinuation = ERROR_MESSAGE_HEADER_RE.test(message);

  const maxIdx = Math.min(index + 1 + options.maxLookahead, lines.length);
  for (let j = index + 1; j < maxIdx; j++) {
    const nextLine = lines[j] ?? '';
    if (isFreshErrorBoundary(nextLine, options.allowRunawayFollowup)) break;

    if (!nextLine.trim()) {
      if (options.stopOnSingleBlank) break;
      inMessageContinuation = false;
      blankStreak++;
      if (
        blankStreak >= 2 ||
        (options.allowRunawayFollowup && errorLine !== null)
      )
        break;
      contextLines.push(nextLine);
      consumedTo = j;
      continue;
    }

    blankStreak = 0;
    if (inMessageContinuation && isGenericErrorContinuationLine(nextLine)) {
      message = `${message} ${nextLine.trim()}`;
    } else {
      inMessageContinuation = false;
    }

    contextLines.push(nextLine);
    scanner.scanLine(nextLine);
    consumedTo = j;

    const lineMatch = nextLine.match(/^l\.(\d+)/);
    if (lineMatch?.[1]) {
      errorLine = parseInt(lineMatch[1], 10);
      sawCodeLine = true;
      if (options.stopImmediatelyOnLineNumber) break;
    } else if (
      options.stopAfterCodeLineIndentDrop &&
      sawCodeLine &&
      !/^\s{4,}/.test(nextLine)
    ) {
      break;
    }
  }

  return {
    message,
    errorLine,
    context: contextLines.join('\n'),
    nextIndex: consumedTo,
  };
}

function classifyWarningSubtype(
  rawLineOrMessage: string,
): DiagnosticWarningSubtype | undefined {
  const text = rawLineOrMessage.toLowerCase();
  if (/(?:over|under)full \\(?:h|v)box/.test(text)) return 'badbox';
  if (text.includes('latex font warning')) return 'font';
  if (
    text.includes('citation') &&
    (text.includes('undefined') || text.includes('biber'))
  ) {
    return 'citation';
  }
  if (
    (text.includes('reference') && text.includes('undefined')) ||
    text.includes('label(s) may have changed')
  ) {
    return 'reference';
  }
  if (text.includes('package ') || text.includes('class ')) return 'package';
  return undefined;
}

function buildTexErrorItem(
  explainer: LatexErrorCatalog,
  file: string,
  line: number | null,
  message: string,
  context: string,
): DiagnosticItem {
  const explanation = explainer.explain(message, context) ?? undefined;
  return new DiagnosticItem({
    file,
    line,
    severity: DiagnosticSeverityVo.error(),
    category: 'error',
    source: 'tex',
    highlightCommand: extractHighlightCommand(message, context),
    message,
    context,
    code: explanation?.code,
    explanation,
    quickFix: resolveQuickFix(message, context),
  });
}

export interface TexLogRuleContext {
  readonly lines: readonly string[];
  readonly index: number;
  readonly defaultFile: string;
  readonly scanner: TexParenStackScanner;
  readonly explainer: LatexErrorCatalog;
}

export interface TexLogRuleResult {
  readonly item: DiagnosticItem;
  readonly nextIndex: number;
}

export interface TexLogRule {
  tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null;
}

export class FileLineErrorRule implements TexLogRule {
  public tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null {
    const line = ctx.lines[ctx.index] ?? '';
    const match = line.match(FILE_LINE_ERROR_REGEX);
    if (!match?.[1] || !match[2] || !match[3]) return null;

    ctx.scanner.scanDiagnosticHeaderLine(line);
    const errorFile = normalizeLogFilePath(match[1].trim(), ctx.defaultFile);
    const cont = consumeErrorContinuation(ctx, {
      maxLookahead: 5,
      initialMessage: match[3].trim(),
      stopOnSingleBlank: true,
      stopAfterCodeLineIndentDrop: true,
    });
    return {
      item: buildTexErrorItem(
        ctx.explainer,
        errorFile,
        parseInt(match[2], 10),
        cont.message,
        cont.context,
      ),
      nextIndex: cont.nextIndex,
    };
  }
}

export class RunawayArgumentRule implements TexLogRule {
  public tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null {
    const line = ctx.lines[ctx.index] ?? '';
    if (!RUNAWAY_ARG_REGEX.test(line)) return null;

    const currentFile = ctx.scanner.scanDiagnosticHeaderLine(line);
    const cont = consumeErrorContinuation(ctx, {
      maxLookahead: 19,
      initialMessage: line.trim(),
      stopImmediatelyOnLineNumber: true,
      allowRunawayFollowup: true,
    });
    const explanation =
      ctx.explainer.getByCode('RUNAWAY_ARGUMENT') ??
      ctx.explainer.explain(line, cont.context) ??
      undefined;
    return {
      item: new DiagnosticItem({
        file: currentFile,
        line: cont.errorLine,
        severity: DiagnosticSeverityVo.error(),
        category: 'error',
        source: 'tex',
        message: line.trim(),
        context: cont.context,
        code: 'RUNAWAY_ARGUMENT',
        explanation,
      }),
      nextIndex: cont.nextIndex,
    };
  }
}

export class BangErrorRule implements TexLogRule {
  public tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null {
    const line = ctx.lines[ctx.index] ?? '';
    if (!line.startsWith('!')) return null;

    const currentFile = ctx.scanner.scanDiagnosticHeaderLine(line);
    const cont = consumeErrorContinuation(ctx, {
      maxLookahead: 19,
      initialMessage: line.slice(1).trim(),
      stopImmediatelyOnLineNumber: true,
    });
    return {
      item: buildTexErrorItem(
        ctx.explainer,
        currentFile,
        cont.errorLine,
        cont.message,
        cont.context,
      ),
      nextIndex: cont.nextIndex,
    };
  }
}

export class LatexWarningRule implements TexLogRule {
  public tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null {
    const line = ctx.lines[ctx.index] ?? '';
    const match = LATEX_WARNING_REGEX.exec(line);
    if (!match?.[1]) return null;

    const currentFile = ctx.scanner.scanDiagnosticHeaderLine(
      line,
      LATEX_WARNING_REGEX,
    );
    let warnMsg = match[1].trim();
    const initialLineMatch = line.match(WARN_LINE_REGEX);
    const initialNum = initialLineMatch?.[1] ?? initialLineMatch?.[2];
    let warnLine = initialNum ? parseInt(initialNum, 10) : null;
    let context = line;
    let nextIndex = ctx.index;

    for (let j = ctx.index + 1; j < ctx.lines.length; j++) {
      const nextRaw = ctx.lines[j] ?? '';
      if (
        !nextRaw ||
        (!/^\s{2,}/.test(nextRaw) && !/^\([a-zA-Z0-9_.-]+\)\s/.test(nextRaw)) ||
        nextRaw.startsWith('!') ||
        LATEX_WARNING_REGEX.test(nextRaw) ||
        BADBOX_REGEX.test(nextRaw) ||
        (nextRaw.startsWith('(') && nextRaw.includes('/'))
      ) {
        break;
      }

      const stripped = nextRaw
        .trim()
        .replace(/^\([a-zA-Z0-9_.-]+\)\s*/, '')
        .trim();
      const extraLineMatch = stripped.match(WARN_LINE_REGEX);
      const extraNum = extraLineMatch?.[1] ?? extraLineMatch?.[2];
      if (extraNum) warnLine = parseInt(extraNum, 10);
      if (stripped) warnMsg += ` ${stripped}`;
      context += `\n${nextRaw}`;
      ctx.scanner.scanLine(nextRaw);
      nextIndex = j;
    }

    const prefixMatch =
      /^(?:LaTeX(?:\s+Font)?|Package\s+[a-zA-Z0-9_.-]+|Class\s+[a-zA-Z0-9_.-]+)\s+Warning/.exec(
        line.trim(),
      );
    const warnPrefix = prefixMatch ? prefixMatch[0] : 'LaTeX Warning';

    const explanation = ctx.explainer.explain(warnMsg, context) ?? undefined;
    return {
      item: new DiagnosticItem({
        file: currentFile,
        line: ctx.scanner.isInsideSystemFile ? null : warnLine,
        severity: DiagnosticSeverityVo.warning(),
        category: 'warning',
        warningSubtype: classifyWarningSubtype(`${line} ${warnMsg}`),
        source: 'tex',
        message: `${warnPrefix}: ${warnMsg}`,
        context,
        code: explanation?.code,
        explanation,
      }),
      nextIndex,
    };
  }
}

export class BadboxAndInlineBibRule implements TexLogRule {
  public tryParse(ctx: TexLogRuleContext): TexLogRuleResult | null {
    const line = ctx.lines[ctx.index] ?? '';

    const bibErrorMatch = line.match(INLINE_BIB_ERROR_REGEX);
    if (bibErrorMatch) {
      const currentFile = ctx.scanner.scanDiagnosticHeaderLine(line);
      const bibFile = bibErrorMatch[4]
        ? normalizeLogFilePath(bibErrorMatch[4], ctx.defaultFile)
        : currentFile;
      return {
        item: new DiagnosticItem({
          file: bibFile,
          line: bibErrorMatch[3] ? parseInt(bibErrorMatch[3], 10) : null,
          severity: DiagnosticSeverityVo.error(),
          category: 'error',
          source: bibErrorMatch[1] ? 'biber' : 'bibtex',
          message: line.trim(),
          context: line,
        }),
        nextIndex: ctx.index,
      };
    }

    const biberWarnMatch = line.match(INLINE_BIBER_WARN_REGEX);
    if (biberWarnMatch?.[1]) {
      const currentFile = ctx.scanner.scanDiagnosticHeaderLine(line);
      return {
        item: new DiagnosticItem({
          file: currentFile,
          line: null,
          severity: DiagnosticSeverityVo.warning(),
          category: 'warning',
          warningSubtype: 'citation',
          source: 'biber',
          message: `Biber Warning: ${biberWarnMatch[1].trim()}`,
          context: line,
        }),
        nextIndex: ctx.index,
      };
    }

    const badboxMatch = BADBOX_REGEX.exec(line);
    if (badboxMatch?.[1]) {
      const currentFile = ctx.scanner.scanDiagnosticHeaderLine(
        line,
        BADBOX_REGEX,
      );
      const explanation = ctx.explainer.explain(line, line) ?? undefined;
      return {
        item: new DiagnosticItem({
          file: currentFile,
          line: parseInt(badboxMatch[1], 10),
          severity: DiagnosticSeverityVo.badbox(),
          category: 'badbox',
          warningSubtype: 'badbox',
          source: 'tex',
          message: line.trim(),
          context: line,
          code: explanation?.code,
          explanation,
        }),
        nextIndex: ctx.index,
      };
    }

    return null;
  }
}

export const DEFAULT_TEX_LOG_RULES: readonly TexLogRule[] = [
  new FileLineErrorRule(),
  new RunawayArgumentRule(),
  new BangErrorRule(),
  new LatexWarningRule(),
  new BadboxAndInlineBibRule(),
];

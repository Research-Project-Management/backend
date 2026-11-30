/**
 * modules/pages/clsi/domain/log-parser/bib-log.parser.ts
 * Pure domain parser for BibTeX and Biber `.blg` compilation logs using a stateful
 * `BibLogCursor` and GoF Chain of Responsibility (`BibLogRule[]`).
 * Zero I/O, zero NestJS imports.
 */

import { SafePath } from '../path.policy';
import { DiagnosticItem, DiagnosticSeverityVo } from './diagnostic.model';
import type { LatexErrorCatalog } from './error.catalog';

const DEFAULT_MAX_BIB_ENTRIES = 100;

export interface BibLogParserOptions {
  maxEntries?: number;
  defaultBibFile?: string;
  explainer?: LatexErrorCatalog;
}

function normalizeBibFilePath(raw: string, fallback: string): string {
  const cleaned = SafePath.normalizeRelPath(
    raw.trim().replace(/^["']|["']$/g, ''),
  );
  return cleaned || fallback;
}

export class BibLogCursor {
  public index = 0;
  public activeBibFile: string;

  constructor(
    public readonly lines: readonly string[],
    defaultBibFile: string,
    public readonly isBiber: boolean,
    public readonly explainer?: LatexErrorCatalog,
  ) {
    this.activeBibFile = defaultBibFile;
  }

  public get currentLine(): string {
    return (this.lines[this.index] ?? '').trimEnd();
  }

  public peek(offset = 1): string {
    return this.lines[this.index + offset] ?? '';
  }

  public advance(steps = 1): void {
    this.index += steps;
  }
}

export interface BibLogRule {
  /**
   * Returns `DiagnosticItem` when matched as a diagnostic, `'consumed'` when matched
   * as state-updating metadata (e.g. active `.bib` file switch), or `null` to pass to next rule.
   */
  tryParse(cursor: BibLogCursor): DiagnosticItem | 'consumed' | null;
}

const BibDataSourceRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match =
      line.match(/^Database file #\d+:\s*(.+)$/i) ??
      line.match(/Found BibTeX data source\s+['"]([^'"]+)['"]/i);
    if (!match?.[1]) return null;
    cursor.activeBibFile = normalizeBibFilePath(
      match[1],
      cursor.activeBibFile,
    );
    return 'consumed';
  },
};

const BiberSubsystemRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match = line.match(/^\[\d+\].*>\s*(ERROR|WARN)\s*-\s*(.+)$/);
    if (!match) return null;

    const isError = match[1] === 'ERROR';
    const rawMessage = match[2].trim();
    const subsystemMatch = rawMessage.match(
      /BibTeX subsystem:[^,]*?([^/\\\s,']+\.bib)(?:_\d+\.utf8)?,?\s*line\s*(\d+)/i,
    );
    const fileMatch =
      subsystemMatch?.[1] ??
      rawMessage.match(/file\s+['"]([^'"]+\.bib)['"]/i)?.[1] ??
      rawMessage.match(/([^/\\\s'"]+\.bib)(?:_\d+\.utf8|\b)/i)?.[1];
    const lineMatch =
      subsystemMatch?.[2] ?? rawMessage.match(/\bline\s+(\d+)\b/i)?.[1];

    const filePath = fileMatch
      ? normalizeBibFilePath(fileMatch, cursor.activeBibFile)
      : cursor.activeBibFile;
    const code = isError
      ? /duplicate/i.test(rawMessage)
        ? 'BIB_DUPLICATE_KEY'
        : 'BIB_SYNTAX_ERROR'
      : /(?:could(?:\s+not|n't)|did(?:\s+not|n't))\s+(?:be\s+)?(?:find|found)|not\s+(?:be\s+)?found|undefined/i.test(
            rawMessage,
          )
        ? 'UNDEFINED_CITATION'
        : undefined;
    const explanation =
      (code ? cursor.explainer?.getByCode(code) : null) ??
      cursor.explainer?.explain(rawMessage, line) ??
      undefined;

    return new DiagnosticItem({
      file: filePath,
      line: lineMatch ? parseInt(lineMatch, 10) : null,
      severity: isError
        ? DiagnosticSeverityVo.error()
        : DiagnosticSeverityVo.warning(),
      category: isError ? 'error' : 'warning',
      ...(isError ? {} : { warningSubtype: 'citation' as const }),
      source: 'biber',
      message: `Biber ${isError ? 'Error' : 'Warning'}: ${rawMessage}`,
      context: line,
      code: code || explanation?.code,
      explanation,
    });
  },
};

const RepeatedEntryRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match = line.match(
      /^Repeated entry---line\s+(\d+)\s+of\s+file\s+(.+)$/i,
    );
    if (!match) return null;

    const nextLine = cursor.peek(1);
    const keyMatch = nextLine.match(/:?\s*@[\w-]+\{([^,\s}]+)/);
    const context = [line, nextLine, cursor.peek(2)].filter(Boolean).join('\n');
    return new DiagnosticItem({
      file: normalizeBibFilePath(match[2], cursor.activeBibFile),
      line: parseInt(match[1], 10),
      severity: DiagnosticSeverityVo.error(),
      category: 'error',
      source: 'bibtex',
      message: keyMatch
        ? `Repeated BibTeX entry "${keyMatch[1]}"`
        : 'Repeated BibTeX entry',
      context,
      code: 'BIB_DUPLICATE_KEY',
      highlightCommand: keyMatch ? keyMatch[1] : undefined,
      explanation: cursor.explainer?.getByCode('BIB_DUPLICATE_KEY') ?? undefined,
    });
  },
};

const LineErrorRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match = line.match(
      /^(.*?)---line\s+(\d+)\s+of\s+file\s+([^\s]+)\s*$/,
    );
    if (!match) return null;

    let rawPrefix = match[1].trim();
    const blockLines: string[] = [];
    if (!rawPrefix && cursor.index > 0) {
      const prevLine = cursor.peek(-1).trim();
      if (
        prevLine &&
        !/^(?:Warning--|Database file #|The top-level|The style file:|This is |Capacity:|Reallocated |You've used )/i.test(
          prevLine,
        ) &&
        !prevLine.includes('skipping whatever remains')
      ) {
        rawPrefix = prevLine;
        blockLines.push(prevLine);
      }
    }
    blockLines.push(line);

    let sawPrevLineHint = false;
    while (cursor.index + 1 < cursor.lines.length) {
      const nextLine = cursor.peek(1);
      if (
        !nextLine.trim() ||
        /^\(There were \d+/i.test(nextLine) ||
        (/^[^\s(]/.test(nextLine) &&
          !/^I'm skipping whatever remains/i.test(nextLine))
      ) {
        break;
      }
      cursor.advance(1);
      blockLines.push(nextLine);
      if (/^\(Error may have been on previous line\)/i.test(nextLine.trim())) {
        sawPrevLineHint = true;
      }
      if (nextLine.includes('skipping whatever remains')) break;
    }

    const baseMsg = rawPrefix || 'BibTeX entry syntax error';
    const code = /repeated(?:\s+bib(?:tex)?)?\s+entry/i.test(rawPrefix)
      ? 'BIB_DUPLICATE_KEY'
      : 'BIB_SYNTAX_ERROR';
    return new DiagnosticItem({
      file: normalizeBibFilePath(match[3], cursor.activeBibFile),
      line: parseInt(match[2], 10),
      severity: DiagnosticSeverityVo.error(),
      category: 'error',
      source: 'bibtex',
      message: sawPrevLineHint
        ? `${baseMsg} (Error may have been on previous line)`
        : baseMsg,
      context: blockLines.join('\n'),
      code,
      explanation: cursor.explainer?.getByCode(code) ?? undefined,
    });
  },
};

const BadCrossRefRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    if (!/^A bad cross reference---entry\s+"([^"]+)"/i.test(line)) return null;
    const nextLine = cursor.peek(1).trim();
    if (nextLine) cursor.advance(1);
    return new DiagnosticItem({
      file: cursor.activeBibFile,
      line: null,
      severity: DiagnosticSeverityVo.error(),
      category: 'error',
      source: 'bibtex',
      message: `${line}${nextLine ? ` ${nextLine}` : ''}`,
      context: [line, nextLine].filter(Boolean).join('\n'),
      code: 'BIB_SYNTAX_ERROR',
      explanation: cursor.explainer?.getByCode('BIB_SYNTAX_ERROR') ?? undefined,
    });
  },
};

const MissingCommandRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match = line.match(
      /^I found no \\(citation|bibdata|bibstyle) commands---while reading file\s+([^\s]+)/i,
    );
    if (!match) return null;
    return new DiagnosticItem({
      file: normalizeBibFilePath(match[2], 'main.tex'),
      line: null,
      severity: DiagnosticSeverityVo.warning(),
      category: 'warning',
      warningSubtype: 'citation',
      source: 'bibtex',
      message: line,
      context: line,
      code: 'UNDEFINED_CITATION',
      explanation:
        cursor.explainer?.getByCode('UNDEFINED_CITATION') ?? undefined,
    });
  },
};

const BibtexWarningRule: BibLogRule = {
  tryParse(cursor) {
    const line = cursor.currentLine;
    const match = line.match(/^Warning--(.+)$/);
    if (!match) return null;

    const warnText = match[1].trim();
    let lineNumber: number | null = null;
    let filePath = cursor.activeBibFile;
    const contextLines: string[] = [line];

    const nextLine = cursor.peek(1).trim();
    const loc = nextLine.match(/^--line\s+(\d+)\s+of\s+file\s+([^\s]+)/);
    if (loc) {
      lineNumber = parseInt(loc[1], 10);
      filePath = normalizeBibFilePath(loc[2], cursor.activeBibFile);
      contextLines.push(nextLine);
      cursor.advance(1);
    }

    const code =
      /(?:didn't find a database entry|could not be found|couldn't find|undefined)/i.test(
        warnText,
      )
        ? 'UNDEFINED_CITATION'
        : undefined;
    return new DiagnosticItem({
      file: filePath,
      line: lineNumber,
      severity: DiagnosticSeverityVo.warning(),
      category: 'warning',
      warningSubtype: 'citation',
      source: cursor.isBiber ? 'biber' : 'bibtex',
      message: `BibTeX Warning: ${warnText}`,
      context: contextLines.join('\n'),
      code,
      explanation: code
        ? (cursor.explainer?.getByCode(code) ?? undefined)
        : undefined,
    });
  },
};

const DEFAULT_BIB_LOG_RULES: readonly BibLogRule[] = [
  BibDataSourceRule,
  BiberSubsystemRule,
  RepeatedEntryRule,
  LineErrorRule,
  BadCrossRefRule,
  MissingCommandRule,
  BibtexWarningRule,
];

export class BibLogParser {
  private readonly maxEntries: number;
  private readonly defaultBibFile: string;
  private readonly explainer?: LatexErrorCatalog;
  private readonly rules: readonly BibLogRule[];

  constructor(
    options: BibLogParserOptions = {},
    rules: readonly BibLogRule[] = DEFAULT_BIB_LOG_RULES,
  ) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_BIB_ENTRIES;
    this.defaultBibFile = options.defaultBibFile || 'references.bib';
    this.explainer = options.explainer;
    this.rules = rules;
  }

  public parse(blgText: string): DiagnosticItem[] {
    if (!blgText || typeof blgText !== 'string') return [];

    const normalized = blgText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    const cursor = new BibLogCursor(
      lines,
      this.defaultBibFile,
      /\bbiber\b/i.test(normalized.slice(0, 400)),
      this.explainer,
    );
    const items: DiagnosticItem[] = [];

    for (; cursor.index < lines.length && items.length < this.maxEntries; cursor.advance(1)) {
      if (!cursor.currentLine) continue;
      for (const rule of this.rules) {
        const result = rule.tryParse(cursor);
        if (result === 'consumed') break;
        if (result) {
          items.push(result);
          break;
        }
      }
    }

    return items;
  }
}

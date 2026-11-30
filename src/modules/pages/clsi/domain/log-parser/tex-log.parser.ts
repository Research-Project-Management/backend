/**
 * modules/pages/clsi/domain/log-parser/tex-log.parser.ts
 * Pure domain LaTeX compilation log analyzer orchestrating `TexParenStackScanner`,
 * GoF `TexLogRule[]` Chain of Responsibility, `BibLogParser`, and `postProcessDiagnostics`.
 * Zero I/O, zero NestJS imports.
 */

import {
  CompilerDiagnostic,
  DiagnosticsSummary,
  LogParseOptions,
} from '../ports';
import { BibLogParser } from './bib-log.parser';
import { DiagnosticItem, LogLineVo } from './diagnostic.model';
import { postProcessDiagnostics } from './diagnostic.normalizer';
import { LatexErrorCatalog } from './error.catalog';
import {
  DEFAULT_TEX_LOG_RULES,
  type TexLogRule,
} from './tex-log-rules';
import { TexParenStackScanner } from './tex-paren-scanner';

export class CompileLogParser {
  private readonly explainer: LatexErrorCatalog;
  private readonly bibLogParser: BibLogParser;
  private readonly rules: readonly TexLogRule[];

  constructor(
    explainer?: LatexErrorCatalog,
    rules: readonly TexLogRule[] = DEFAULT_TEX_LOG_RULES,
  ) {
    this.explainer = explainer ?? new LatexErrorCatalog();
    this.bibLogParser = new BibLogParser({ explainer: this.explainer });
    this.rules = rules;
  }

  /**
   * Parses TeX + BibTeX/Biber logs into post-processed diagnostics.
   * Delegates to `parseWithSummary()` so deduplication, cascade suppression,
   * and summary counting share one single source of truth.
   */
  public parse(
    logText: string,
    defaultFile = 'main.tex',
    options?: LogParseOptions,
  ): CompilerDiagnostic[] {
    return this.parseWithSummary(logText, defaultFile, options).diagnostics;
  }

  /**
   * Unified entrypoint returning both post-processed diagnostics and summary metrics
   * across TeX output logs (`output.log`) and BibTeX/Biber logs (`*.blg`).
   */
  public parseWithSummary(
    logText: string,
    defaultFile = 'main.tex',
    options?: LogParseOptions,
  ): {
    diagnostics: CompilerDiagnostic[];
    summary: DiagnosticsSummary;
  } {
    const hasTexLog = typeof logText === 'string' && logText.length > 0;
    const bibLogs = options?.bibLogs ?? [];
    if (!hasTexLog && bibLogs.length === 0) {
      return {
        diagnostics: [],
        summary: {
          totalErrors: 0,
          totalWarnings: 0,
          totalBadboxes: 0,
          suppressedCascadeCount: 0,
          truncated: false,
        },
      };
    }

    const items: DiagnosticItem[] = hasTexLog
      ? this.parseTexParenTreeLog(logText, defaultFile)
      : [];

    for (const bib of bibLogs) {
      if (bib?.content) {
        items.push(...this.bibLogParser.parse(bib.content));
      }
    }

    const rawDiagnostics = items.map((item) => this.mapDiagnosticItem(item));
    return postProcessDiagnostics(rawDiagnostics, {
      stopOnFirstError: options?.stopOnFirstError,
      maxDiagnostics: options?.maxDiagnostics,
    });
  }

  public parseTexParenTreeLog(
    logText: string,
    defaultFile = 'main.tex',
  ): DiagnosticItem[] {
    const diagnostics: DiagnosticItem[] = [];
    const lines = LogLineVo.unwrap(logText);
    const scanner = new TexParenStackScanner(defaultFile);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      let matched = false;

      for (const rule of this.rules) {
        const result = rule.tryParse({
          lines,
          index: i,
          defaultFile,
          scanner,
          explainer: this.explainer,
        });
        if (result) {
          diagnostics.push(result.item);
          i = result.nextIndex;
          matched = true;
          break;
        }
      }

      if (!matched) {
        scanner.scanLine(line);
      }
    }

    return diagnostics;
  }

  private mapDiagnosticItem(item: DiagnosticItem): CompilerDiagnostic {
    const context = item.context || item.message;
    let message = item.message;
    if (item.severity.isWarning()) {
      message = message
        .replace(/\s*(?:on input line|at lines?)\s+\d+(?:--\d+)?\.?$/i, '')
        .replace(/\.$/, '')
        .trim();
    }

    const enriched = this.explainer.resolveDiagnosticEnrichment({
      message,
      context,
      existingCode: item.code,
      existingExplanation: item.explanation,
      existingHighlight: item.highlightCommand,
      existingQuickFix: item.quickFix,
      includeQuickFix: false,
    });

    const severity: 'error' | 'warning' | 'badbox' | 'info' =
      item.severity.isError()
        ? 'error'
        : item.severity.isWarning()
          ? 'warning'
          : item.severity.isBadbox()
            ? 'badbox'
            : 'info';

    const explanation = item.explanation ?? enriched.explanation;

    return {
      file: item.file,
      line: item.line,
      ...(item.column ? { column: item.column } : {}),
      message,
      context,
      severity,
      category: item.category || severity,
      ...(item.warningSubtype ? { warningSubtype: item.warningSubtype } : {}),
      ...(item.source ? { source: item.source } : { source: 'tex' }),
      ...(enriched.highlightCommand
        ? { highlightCommand: enriched.highlightCommand }
        : {}),
      ...(enriched.code ? { code: enriched.code } : {}),
      ...(enriched.suggestion ? { suggestion: enriched.suggestion } : {}),
      ...(enriched.quickFix ? { quickFix: enriched.quickFix } : {}),
      ...(explanation
        ? {
            explanation: {
              title: explanation.title,
              whyItHappened: explanation.explanation,
              howToFix:
                explanation.suggestedFix || explanation.commonCauses[0] || '',
            },
          }
        : {}),
    };
  }
}

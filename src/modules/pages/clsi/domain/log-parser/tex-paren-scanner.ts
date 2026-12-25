/**
 * modules/pages/clsi/domain/log-parser/tex-paren-scanner.ts
 * Stateful O(N) TeX paren-tree scanner using sticky RegExps (`iy`) with zero substring slicing.
 * Tracks open `(file.tex ... )` scopes unconditionally across every log line.
 */

import {
  cleanNonFileParens,
  normalizeLogFilePath,
  TEX_LOG_EXT_PATTERN,
} from './diagnostic.model';

interface ParenFrame {
  isFile: boolean;
  file?: string;
  isSystem?: boolean;
}

const SYSTEM_PACKAGE_EXT_RE = /\.(?:sty|cls|def|ldf|fd|cfg|mkii)$/i;

const QUOTED_FILE_STICKY_RE = new RegExp(
  `"((?:\\.{0,2}[\\\\/]|\\/|[a-zA-Z]:[\\\\/]?|[a-zA-Z0-9_.-]+[\\\\/])?[^()"]+\\.(?:${TEX_LOG_EXT_PATTERN}))"(?=\\s|\\)|\\[|$)`,
  'iy',
);

const UNQUOTED_FILE_STICKY_RE = new RegExp(
  `((?:\\.{0,2}[\\\\/]|\\/|[a-zA-Z]:[\\\\/]?|[a-zA-Z0-9_.-]+[\\\\/])?[^()\\s"]+\\.(?:${TEX_LOG_EXT_PATTERN}))(?=\\s|\\)|\\[|$)`,
  'iy',
);

const SPACED_PATH_FILE_STICKY_RE = new RegExp(
  `((?:\\.{1,2}[\\\\/]|\\/compile\\/|compiles\\/|[a-zA-Z]:[\\\\/])[^()"\\r\\n\\\\=:]*?\\.(?:${TEX_LOG_EXT_PATTERN}))(?=\\s|\\)|\\[|$)`,
  'iy',
);

const COMPILE_MOUNT_STICKY_RE =
  /(\/?compile\/[a-zA-Z0-9_./-]+)(?=\s|\)|\[|$)/iy;

const FILE_CANDIDATE_PATTERNS: readonly RegExp[] = [
  QUOTED_FILE_STICKY_RE,
  UNQUOTED_FILE_STICKY_RE,
  SPACED_PATH_FILE_STICKY_RE,
  COMPILE_MOUNT_STICKY_RE,
];

function matchStickyFileAt(
  text: string,
  offsetAfterOpenParen: number,
): RegExpExecArray | null {
  for (const pattern of FILE_CANDIDATE_PATTERNS) {
    pattern.lastIndex = offsetAfterOpenParen;
    const match = pattern.exec(text);
    if (match) {
      return match;
    }
  }
  return null;
}

export class TexParenStackScanner {
  private readonly parenStack: ParenFrame[];
  private readonly fileStack: string[];

  constructor(private readonly defaultFile = 'main.tex') {
    this.parenStack = [{ isFile: true, file: defaultFile }];
    this.fileStack = [defaultFile];
  }

  public get currentFile(): string {
    return this.fileStack[this.fileStack.length - 1] ?? this.defaultFile;
  }

  public get isInsideSystemFile(): boolean {
    return this.parenStack.some((frame) => frame.isSystem === true);
  }

  public get depth(): number {
    return this.parenStack.length;
  }

  /**
   * Cleans balanced non-file parenthetical expressions and scans the entire line left-to-right.
   */
  public scanLine(rawLine: string): void {
    if (!rawLine || (!rawLine.includes('(') && !rawLine.includes(')'))) {
      return;
    }
    const cleaned = cleanNonFileParens(rawLine);
    this.scanCleanedRange(cleaned, 0, cleaned.length);
  }

  /**
   * Resolves the active TeX source file at `headerPattern` (or start of line) on `rawLine`
   * while scanning all parentheses both before and after the header in chronological order.
   */
  public scanDiagnosticHeaderLine(
    rawLine: string,
    headerPattern?: RegExp,
  ): string {
    if (!rawLine || (!rawLine.includes('(') && !rawLine.includes(')'))) {
      return this.currentFile;
    }
    const cleaned = cleanNonFileParens(rawLine);
    const match = headerPattern ? headerPattern.exec(cleaned) : null;
    const clampedSplit = match
      ? Math.max(0, Math.min(match.index, cleaned.length))
      : 0;
    if (clampedSplit > 0) {
      this.scanCleanedRange(cleaned, 0, clampedSplit);
    }
    const activeAtHeader = this.currentFile;
    if (clampedSplit < cleaned.length) {
      this.scanCleanedRange(cleaned, clampedSplit, cleaned.length);
    }
    return activeAtHeader;
  }

  public scanCleanedRange(
    cleanedText: string,
    startIdx: number,
    endIdx: number,
  ): void {
    const limit = Math.min(endIdx, cleanedText.length);
    let idx = Math.max(0, startIdx);

    while (idx < limit) {
      const ch = cleanedText.charCodeAt(idx);
      if (ch === 40) {
        // '('
        const match = matchStickyFileAt(cleanedText, idx + 1);
        if (match) {
          const candidatePath = (match[1] || match[0])
            .trim()
            .replace(/^"+|"+$/g, '');
          const cleanPath = normalizeLogFilePath(
            candidatePath,
            this.defaultFile,
          );
          const isSystem =
            cleanPath.includes('texmf') ||
            cleanPath.includes('texlive') ||
            SYSTEM_PACKAGE_EXT_RE.test(cleanPath);

          if (
            !isSystem &&
            this.parenStack.length === 1 &&
            this.defaultFile === 'main.tex' &&
            this.parenStack[0]?.file === 'main.tex'
          ) {
            this.parenStack[0].file = cleanPath;
            this.fileStack[0] = cleanPath;
          }

          if (!isSystem) {
            this.parenStack.push({ isFile: true, file: cleanPath });
            this.fileStack.push(cleanPath);
          } else {
            this.parenStack.push({ isFile: false, isSystem: true });
          }

          idx += 1 + match[0].length;
          continue;
        }
        this.parenStack.push({ isFile: false });
      } else if (ch === 41) {
        // ')'
        if (this.parenStack.length > 1) {
          const popped = this.parenStack.pop();
          if (popped?.isFile && this.fileStack.length > 1) {
            this.fileStack.pop();
          }
        }
      }
      idx++;
    }
  }
}

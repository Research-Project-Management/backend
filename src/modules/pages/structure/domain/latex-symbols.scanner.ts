/**
 * modules/pages/structure/domain/latex-symbols.scanner.ts
 * Pure GoF Visitor (`LatexTokenVisitor`) scanning LaTeX / BibTeX lines in a single
 * O(|L|) pass with fast `\` line skipping and zero per-line `new RegExp` allocations.
 */

import { parseBibtexEntries } from '@/modules/pages/core';
import {
  type LatexOutlineEntryDto,
  LatexOutlineExtractor,
} from './latex-outline.extractor';
import type {
  ProjectSymbolCitationDto,
  ProjectSymbolCommandDto,
  ProjectSymbolEnvironmentDto,
  ProjectSymbolLabelDto,
  ProjectSymbolOutlineDto,
  ProjectSymbolPackageDto,
} from '../dto/symbols.dto';

export interface CachedDocSymbols {
  readonly labels: ProjectSymbolLabelDto[];
  readonly citations: ProjectSymbolCitationDto[];
  readonly customCommands: ProjectSymbolCommandDto[];
  readonly customEnvironments: ProjectSymbolEnvironmentDto[];
  readonly packages: ProjectSymbolPackageDto[];
  readonly bibliographies: string[];
  readonly includedFiles: string[];
  readonly outline: ProjectSymbolOutlineDto[];
  readonly outlineEntries: LatexOutlineEntryDto[];
}

export interface LatexTokenVisitor {
  onLabel(item: ProjectSymbolLabelDto): void;
  onCommand(item: ProjectSymbolCommandDto): void;
  onEnvironment(item: ProjectSymbolEnvironmentDto): void;
  onPackage(item: ProjectSymbolPackageDto): void;
  onInclude(path: string): void;
  onBibliography(path: string): void;
  onSection(item: ProjectSymbolOutlineDto): void;
  onCitation(item: ProjectSymbolCitationDto): void;
}

const SECTION_LEVELS: Readonly<Record<string, number>> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};

const TOKEN_DISPATCH_RE = /\\([a-zA-Z@]+)\*?/g;
const BRACE_ARG_STICKY_RE = /\s*\{\s*([^}]+?)\s*\}/y;
const NEWCMD_ARGS_STICKY_RE =
  /\s*\{?\s*(\\[a-zA-Z@]+)\s*\}?(?:\s*\[(\d+)\])?(?:\s*\[([^\]]*)\])?/y;
const MATHOP_ARGS_STICKY_RE = /\s*\{\s*(\\[a-zA-Z@]+)\s*\}\s*\{\s*([^}]*)\s*\}/y;
const DEF_ARGS_STICKY_RE = /\s*(\\[a-zA-Z@]+)(?:#\d+)*/y;
const NEWENV_ARGS_STICKY_RE = /\s*\{\s*([^}]+?)\s*\}(?:\s*\[(\d+)\])?/y;
const OPT_AND_BRACE_STICKY_RE = /\s*(?:\[([^\]]*)\])?\s*\{\s*([^}]+?)\s*\}/y;
const SECTION_ARGS_STICKY_RE = /(?:\[[^\]]*\])?\{([^}]*)\}/y;

function execAt(re: RegExp, str: string, idx: number): RegExpExecArray | null {
  re.lastIndex = idx;
  return re.exec(str);
}

export function scanLatexLinesWithVisitor(
  filePath: string,
  lines: readonly string[],
  visitor: LatexTokenVisitor,
): void {
  let offset = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    if (rawLine.indexOf('\\') === -1) {
      offset += rawLine.length + 1;
      continue;
    }
    const cleanLine = LatexOutlineExtractor.stripComment(rawLine);
    if (cleanLine.indexOf('\\') === -1) {
      offset += rawLine.length + 1;
      continue;
    }

    const line = i + 1;
    let ctxText: string | undefined;
    TOKEN_DISPATCH_RE.lastIndex = 0;
    let tok: RegExpExecArray | null;

    while ((tok = TOKEN_DISPATCH_RE.exec(cleanLine)) !== null) {
      const cmd = tok[1]!;
      const start = tok.index;
      const after = start + tok[0].length;

      switch (cmd) {
        case 'label': {
          const key = execAt(BRACE_ARG_STICKY_RE, cleanLine, after)?.[1]?.trim();
          if (key) {
            ctxText ??= cleanLine.trim().slice(0, 120);
            visitor.onLabel({ key, file: filePath, line, context: ctxText });
          }
          break;
        }
        case 'newcommand':
        case 'renewcommand':
        case 'providecommand':
        case 'DeclareRobustCommand': {
          const m = execAt(NEWCMD_ARGS_STICKY_RE, cleanLine, after);
          if (m?.[1]) {
            const name = m[1].trim();
            const argCount = m[2] ? parseInt(m[2], 10) : 0;
            const hasDefault = m[3] !== undefined;
            const defaultValue = m[3];
            const signature =
              argCount > 0
                ? `${name}${hasDefault ? `[${defaultValue}]` : ''}${'{...}'.repeat(Math.max(0, argCount - (hasDefault ? 1 : 0)))}`
                : name;
            visitor.onCommand({
              name, argCount, hasDefault, defaultValue, file: filePath, line, signature,
            });
          }
          break;
        }
        case 'DeclareMathOperator': {
          const m = execAt(MATHOP_ARGS_STICKY_RE, cleanLine, after);
          if (m?.[1]) {
            const name = m[1].trim();
            visitor.onCommand({
              name, argCount: 0, expansion: m[2]?.trim(), file: filePath, line, signature: name,
            });
          }
          break;
        }
        case 'def':
        case 'gdef':
        case 'edef':
        case 'xdef': {
          const name = execAt(DEF_ARGS_STICKY_RE, cleanLine, after)?.[1]?.trim();
          if (name) {
            visitor.onCommand({ name, argCount: 0, file: filePath, line, signature: name });
          }
          break;
        }
        case 'newenvironment':
        case 'renewenvironment': {
          const m = execAt(NEWENV_ARGS_STICKY_RE, cleanLine, after);
          if (m?.[1]) {
            visitor.onEnvironment({
              name: m[1].trim(), argCount: m[2] ? parseInt(m[2], 10) : 0, file: filePath, line,
            });
          }
          break;
        }
        case 'usepackage':
        case 'RequirePackage': {
          const m = execAt(OPT_AND_BRACE_STICKY_RE, cleanLine, after);
          if (m?.[2]) {
            const options = m[1]?.trim();
            for (const rawPkg of m[2].split(',')) {
              const name = rawPkg.trim();
              if (name) visitor.onPackage({ name, options, file: filePath, line });
            }
          }
          break;
        }
        case 'input':
        case 'include':
        case 'subfile':
        case 'includeonly': {
          const rawInc = execAt(BRACE_ARG_STICKY_RE, cleanLine, after)?.[1]?.trim();
          if (rawInc) {
            visitor.onInclude(rawInc.endsWith('.tex') ? rawInc : `${rawInc}.tex`);
          }
          break;
        }
        case 'bibliography':
        case 'addbibresource':
        case 'nobibliography': {
          const m = execAt(OPT_AND_BRACE_STICKY_RE, cleanLine, after);
          if (m?.[2]) {
            for (const rawBib of m[2].split(',')) {
              const b = rawBib.trim();
              if (b) visitor.onBibliography(b.endsWith('.bib') ? b : `${b}.bib`);
            }
          }
          break;
        }
        case 'part':
        case 'chapter':
        case 'section':
        case 'subsection':
        case 'subsubsection':
        case 'paragraph':
        case 'subparagraph': {
          const m = execAt(SECTION_ARGS_STICKY_RE, cleanLine, after);
          if (m) {
            const title = (m[1] ?? '').trim() || cmd;
            visitor.onSection({
              title, level: SECTION_LEVELS[cmd] ?? 2, levelName: cmd,
              file: filePath, line, from: offset + start,
            });
          }
          break;
        }
        case 'bibitem': {
          const key = execAt(OPT_AND_BRACE_STICKY_RE, cleanLine, after)?.[2]?.trim();
          if (key) {
            visitor.onCitation({ key, type: 'bibitem', title: key, file: filePath, line });
          }
          break;
        }
        default:
          break;
      }
    }
    offset += rawLine.length + 1;
  }
}

export function extractSingleDocSymbols(
  filePath: string,
  lines: readonly string[],
): CachedDocSymbols {
  const lower = filePath.toLowerCase();
  const labels: ProjectSymbolLabelDto[] = [];
  const citations: ProjectSymbolCitationDto[] = [];
  const customCommands: ProjectSymbolCommandDto[] = [];
  const customEnvironments: ProjectSymbolEnvironmentDto[] = [];
  const packages: ProjectSymbolPackageDto[] = [];
  const bibliographies: string[] = [];
  const includedFiles: string[] = [];
  const outline: ProjectSymbolOutlineDto[] = [];

  if (lower.endsWith('.bib')) {
    bibliographies.push(filePath);
    for (const e of parseBibtexEntries(lines.join('\n'))) {
      citations.push({
        key: e.key, type: e.type, title: e.title, author: e.author, year: e.year,
        journal: e.journal, booktitle: e.booktitle, publisher: e.publisher,
        doi: e.doi, url: e.url, abstract: e.abstract, volume: e.volume,
        number: e.number, pages: e.pages, file: filePath, line: 1,
      });
    }
    return {
      labels, citations, customCommands, customEnvironments,
      packages, bibliographies, includedFiles, outline, outlineEntries: [],
    };
  }

  if (!/\.(?:tex|sty|cls|ltx)$/.test(lower)) {
    return {
      labels, citations, customCommands, customEnvironments,
      packages, bibliographies, includedFiles, outline, outlineEntries: [],
    };
  }

  scanLatexLinesWithVisitor(filePath, lines, {
    onLabel: (x) => labels.push(x),
    onCommand: (x) => customCommands.push(x),
    onEnvironment: (x) => customEnvironments.push(x),
    onPackage: (x) => packages.push(x),
    onInclude: (x) => includedFiles.push(x),
    onBibliography: (x) => bibliographies.push(x),
    onSection: (x) => outline.push(x),
    onCitation: (x) => citations.push(x),
  });

  return {
    labels, citations, customCommands, customEnvironments,
    packages, bibliographies, includedFiles, outline,
    outlineEntries: lower.endsWith('.tex')
      ? LatexOutlineExtractor.extractFromLines(lines, filePath)
      : [],
  };
}

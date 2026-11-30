/**
 * modules/pages/clsi/domain/log-parser/latex-package.lookup.ts
 * Canonical LaTeX command/environment -> package lookup tables, highlight-token extractor,
 * and deterministic preamble/environment QuickFix resolver.
 */

import { hasVietnameseCharacters } from '@/modules/pages/core';
import type { QuickFixVo } from './diagnostic.model';

export const PKG_LOOKUP: Readonly<Record<string, string>> = {
  includegraphics: 'graphicx',
  graphicspath: 'graphicx',
  rotatebox: 'graphicx',
  scalebox: 'graphicx',
  resizebox: 'graphicx',
  textcolor: 'xcolor',
  colorbox: 'xcolor',
  definecolor: 'xcolor',
  rowcolor: 'xcolor',
  cellcolor: 'xcolor',
  href: 'hyperref',
  url: 'hyperref',
  hyperref: 'hyperref',
  toprule: 'booktabs',
  midrule: 'booktabs',
  bottomrule: 'booktabs',
  cmidrule: 'booktabs',
  multirow: 'multirow',
  SI: 'siunitx',
  si: 'siunitx',
  num: 'siunitx',
  ang: 'siunitx',
  qty: 'siunitx',
  unit: 'siunitx',
  mathbb: 'amssymb',
  mathcal: 'amssymb',
  mathfrak: 'amssymb',
  checkmark: 'amssymb',
  leqslant: 'amssymb',
  geqslant: 'amssymb',
  text: 'amsmath',
  dfrac: 'amsmath',
  tfrac: 'amsmath',
  binom: 'amsmath',
  DeclareMathOperator: 'amsmath',
  numberwithin: 'amsmath',
  boldsymbol: 'amsmath',
  bm: 'bm',
  cancel: 'cancel',
  bcancel: 'cancel',
  xcancel: 'cancel',
  sout: 'ulem',
  uwave: 'ulem',
  ul: 'soul',
  hl: 'soul',
  st: 'soul',
  todo: 'todonotes',
  lstinputlisting: 'listings',
  lstset: 'listings',
  mintinline: 'minted',
  inputminted: 'minted',
  subfloat: 'subfig',
  subfigure: 'subcaption',
  subtable: 'subcaption',
  FloatBarrier: 'placeins',
  lipsum: 'lipsum',
  blindtext: 'blindtext',
  fontawesome: 'fontawesome5',
  faIcon: 'fontawesome5',
  tikz: 'tikz',
  usetikzlibrary: 'tikz',
  pgfplotsset: 'pgfplots',
  citep: 'natbib',
  citet: 'natbib',
  citeauthor: 'natbib',
  citeyear: 'natbib',
  parencite: 'biblatex',
  textcite: 'biblatex',
  footcite: 'biblatex',
  addbibresource: 'biblatex',
  printbibliography: 'biblatex',
  enquote: 'csquotes',
  cleveref: 'cleveref',
  cref: 'cleveref',
  Cref: 'cleveref',
  SetAlgoLined: 'algorithm2e',
  KwResult: 'algorithm2e',
  KwData: 'algorithm2e',
  State: 'algpseudocode',
  Ensure: 'algpseudocode',
  Require: 'algpseudocode',
  newacronym: 'glossaries',
  newglossaryentry: 'glossaries',
  gls: 'glossaries',
};

export const ENV_PKG_LOOKUP: Readonly<Record<string, string>> = {
  align: 'amsmath',
  'align*': 'amsmath',
  gather: 'amsmath',
  'gather*': 'amsmath',
  multline: 'amsmath',
  'multline*': 'amsmath',
  flalign: 'amsmath',
  'flalign*': 'amsmath',
  alignat: 'amsmath',
  'alignat*': 'amsmath',
  split: 'amsmath',
  cases: 'amsmath',
  matrix: 'amsmath',
  pmatrix: 'amsmath',
  bmatrix: 'amsmath',
  Bmatrix: 'amsmath',
  vmatrix: 'amsmath',
  Vmatrix: 'amsmath',
  smallmatrix: 'amsmath',
  subequations: 'amsmath',
  proof: 'amsthm',
  lstlisting: 'listings',
  minted: 'minted',
  tikzpicture: 'tikz',
  axis: 'pgfplots',
  semilogyaxis: 'pgfplots',
  loglogaxis: 'pgfplots',
  subfigure: 'subcaption',
  subtable: 'subcaption',
  tabularx: 'tabularx',
  longtable: 'longtable',
  sidewaystable: 'rotating',
  sidewaysfigure: 'rotating',
  landscape: 'pdflscape',
  algorithm: 'algorithm',
  algorithmic: 'algpseudocode',
  algorithm2e: 'algorithm2e',
  frame: 'beamer',
  block: 'beamer',
  columns: 'beamer',
  multicols: 'multicol',
  wrapfigure: 'wrapfig',
  wraptable: 'wrapfig',
  comment: 'verbatim',
};

export function extractHighlightCommand(
  rawMessage: string,
  context: string,
): string | undefined {
  const msgLower = rawMessage.toLowerCase();
  const combined = `${rawMessage}\n${context}`;

  if (msgLower.includes('undefined control sequence')) {
    const lineSnippet = context.match(/l\.\d+\s+([^\n]+)/)?.[1] ?? '';
    const lineCmds = Array.from(lineSnippet.matchAll(/\\([a-zA-Z@]+)/g));
    if (lineCmds.length > 0) {
      return `\\${lineCmds[lineCmds.length - 1][1]}`;
    }
    const ctxCmds = Array.from(combined.matchAll(/\\([a-zA-Z@]+)/g));
    if (ctxCmds.length > 0) {
      return `\\${ctxCmds[ctxCmds.length - 1][1]}`;
    }
  }

  const envMismatch = combined.match(
    /\\begin\{([^}]+)\}\s*(?:on input line \d+\s*)?ended by \\end\{([^}]+)\}/i,
  );
  if (envMismatch?.[2]) {
    return `\\end{${envMismatch[2].trim()}}`;
  }

  const envUndef = combined.match(
    /environment\s+[`']?([^`'\s}]+)[`']?\s+undefined/i,
  );
  if (envUndef?.[1]) {
    return `\\begin{${envUndef[1].trim()}}`;
  }

  const fileNotFound = combined.match(/file\s+[`']([^`']+)'\s+not found/i);
  if (fileNotFound?.[1]) {
    return fileNotFound[1].trim();
  }

  return undefined;
}

export function resolveQuickFix(
  message: string,
  context: string,
): QuickFixVo | undefined {
  const combined = `${message}\n${context}`;

  const unicodeMatch = combined.match(
    /unicode character\s+(\S+)\s+\(U\+([0-9A-F]{4,6})\)[\s\S]*not set up for use with latex/i,
  );
  if (unicodeMatch?.[1] && unicodeMatch[2]) {
    const charStr = unicodeMatch[1];
    const cp = parseInt(unicodeMatch[2], 16);
    const cpChar = Number.isFinite(cp) ? String.fromCodePoint(cp) : charStr;
    if (hasVietnameseCharacters(charStr) || hasVietnameseCharacters(cpChar)) {
      return {
        description:
          'Add \\usepackage[T5]{fontenc} for Vietnamese Unicode support',
        replacementText: '\\usepackage[T5]{fontenc}',
      };
    }
    if (Number.isFinite(cp) && cp >= 0x00a0 && cp <= 0x017f) {
      return {
        description: 'Add \\usepackage[T1]{fontenc} for Latin Unicode support',
        replacementText: '\\usepackage[T1]{fontenc}',
      };
    }
  }

  if (/undefined control sequence/i.test(combined)) {
    const cmdMatches = Array.from(combined.matchAll(/\\([a-zA-Z@]+)/g));
    for (let idx = cmdMatches.length - 1; idx >= 0; idx--) {
      const cmd = cmdMatches[idx]?.[1];
      const pkg = cmd ? PKG_LOOKUP[cmd] : undefined;
      if (pkg) {
        return {
          description: `Add \\usepackage{${pkg}} to preamble`,
          replacementText: `\\usepackage{${pkg}}`,
        };
      }
    }
  }

  const envUndefMatch = combined.match(
    /environment\s+[`']?([^`'\s}]+)[`']?\s+undefined/i,
  );
  if (envUndefMatch?.[1]) {
    const envName = envUndefMatch[1].trim();
    const pkg = ENV_PKG_LOOKUP[envName];
    if (pkg) {
      return {
        description: `Add \\usepackage{${pkg}} for \\begin{${envName}}`,
        replacementText: `\\usepackage{${pkg}}`,
      };
    }
  }

  const envMismatchMatch = combined.match(
    /\\begin\{([^}]+)\}\s*(?:on input line \d+\s*)?ended by \\end\{([^}]+)\}/i,
  );
  if (envMismatchMatch?.[1] && envMismatchMatch[2]) {
    const expectedEnv = envMismatchMatch[1].trim();
    return {
      description: `Replace with \\end{${expectedEnv}}`,
      replacementText: `\\end{${expectedEnv}}`,
    };
  }

  return undefined;
}

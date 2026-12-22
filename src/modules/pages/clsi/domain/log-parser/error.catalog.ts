/**
 * modules/pages/clsi/domain/log-parser/error.catalog.ts
 * Pure domain LaTeX error knowledge base, cascade suppression graph, and unified suggestion resolver.
 * Zero I/O, zero NestJS imports.
 */

import {
  ErrorExplanationProps,
  ErrorExplanationVo,
  type QuickFixVo,
} from './diagnostic.model';
import {
  ENV_PKG_LOOKUP,
  extractHighlightCommand,
  PKG_LOOKUP,
  resolveQuickFix,
} from './latex-package.lookup';

export { ENV_PKG_LOOKUP, extractHighlightCommand, PKG_LOOKUP, resolveQuickFix };

export const CASCADE_SUPPRESSION_MAP: Record<string, string[]> = {
  RUNAWAY_ARGUMENT: ['EMERGENCY_STOP'],
  UNBALANCED_BRACES: ['EMERGENCY_STOP'],
  FILE_NOT_FOUND: ['EMERGENCY_STOP'],
  MISSING_BEGIN_DOCUMENT: ['EMERGENCY_STOP'],
  // An undefined primitive can make TeX report a second, misleading
  // `Missing \\begin{document}` and repeat the same undefined command for
  // every subsequent line. Keep the first diagnostic as the root cause and
  // collapse those deterministic follow-ups into the cascade summary.
  UNDEFINED_CONTROL_SEQUENCE: [
    'EMERGENCY_STOP',
    'UNDEFINED_CONTROL_SEQUENCE',
    'MISSING_BEGIN_DOCUMENT',
  ],
  ENVIRONMENT_MISMATCH: ['EMERGENCY_STOP', 'UNBALANCED_BRACES'],
  ENVIRONMENT_UNDEFINED: ['EMERGENCY_STOP'],
  EXTRA_ALIGNMENT_TAB: ['EMERGENCY_STOP'],
  UNICODE_CHAR_NOT_SET_UP: ['EMERGENCY_STOP'],
  USEPACKAGE_BEFORE_DOCUMENTCLASS: ['EMERGENCY_STOP'],
};

export const FATAL_CASCADE_PATTERNS: RegExp[] = [
  /fatal error occurred, no output pdf/i,
  /^==> fatal error occurred/i,
  /^no pages of output\.?$/i,
  /latex error:\s*too many errors/i,
];

export interface RuleDefinition extends ErrorExplanationProps {
  patterns: RegExp[];
}

export interface DiagnosticEnrichment {
  code?: string;
  suggestion?: string;
  explanation?: ErrorExplanationVo;
  highlightCommand?: string;
  quickFix?: QuickFixVo;
}

const KB_URL = 'https://latexref.xyz/dev/latex2e.html';

function defineRule(
  code: string,
  title: string,
  explanation: string,
  commonCauses: string[],
  suggestedFix: string,
  exampleSnippet: string,
  anchor: string,
  patterns: RegExp[],
): RuleDefinition {
  return {
    code,
    title,
    explanation,
    commonCauses,
    suggestedFix,
    exampleSnippet,
    documentationUrl: anchor ? `${KB_URL}#${anchor}` : KB_URL,
    patterns,
  };
}

const CATALOG_RULES: readonly RuleDefinition[] = [
  defineRule(
    'UNDEFINED_CONTROL_SEQUENCE',
    'Undefined Control Sequence',
    'LaTeX encountered a macro command (starting with a backslash \\) that it does not recognize.',
    [
      'A typo in the command name (e.g. \\beign instead of \\begin).',
      'Missing package that defines this command in the preamble (e.g. \\includegraphics without \\usepackage{graphicx}).',
      'Using a math command outside of math mode ($...$ or \\[...\\]).',
    ],
    'Check the spelling of the command, or add \\usepackage{<package_name>} to your document preamble.',
    '\\usepackage{amsmath}\n\\usepackage{graphicx}',
    'Undefined_control_sequence',
    [/undefined control sequence/i],
  ),
  defineRule(
    'UNICODE_CHAR_NOT_SET_UP',
    'Unsupported Unicode Character',
    'pdfLaTeX encountered a non-ASCII Unicode character without a font encoding package that maps it.',
    [
      'Using Vietnamese or accented Unicode text with pdfLaTeX without loading \\usepackage[T5]{fontenc} (Vietnamese) or \\usepackage[T1]{fontenc} (European Latin).',
      'Using non-Latin scripts (CJK, Cyrillic, Greek, Arabic) or Unicode symbols under pdfLaTeX instead of XeLaTeX or LuaLaTeX.',
    ],
    'For Vietnamese text in pdfLaTeX, add \\usepackage[T5]{fontenc} to your preamble. For broader Unicode scripts, switch the compiler to XeLaTeX or LuaLaTeX in Project Settings.',
    '\\usepackage[T5]{fontenc}',
    '',
    [
      /unicode character .+ not set up for use with latex/i,
      /package inputenc error:\s*unicode character/i,
    ],
  ),
  defineRule(
    'MISSING_MATH_DELIMITER',
    'Missing $ inserted',
    'LaTeX detected a math character or command (such as an underscore _, caret ^, or Greek symbol \\alpha) in regular text mode.',
    [
      'Using an unescaped underscore "_" (such as in a variable or file name file_name) instead of "\\_".',
      'Writing mathematical notation without wrapping it in "$" or "\\[...\\]" math delimiters.',
    ],
    'Wrap math expressions in $...$, or escape plain-text underscores with a backslash "\\_".',
    'Value $x_1$ or file path my\\_file.tex',
    'Missing_$_inserted',
    [/missing \$ inserted/i],
  ),
  defineRule(
    'FILE_NOT_FOUND',
    'File Not Found',
    'The compiler cannot find the file referenced via \\input, \\include, \\includegraphics, or \\usepackage.',
    [
      'Incorrect file path or file extension (e.g. .png, .jpg, .tex).',
      'File name contains unsupported spaces or special characters.',
      'The package or asset has not been uploaded to the project folder.',
    ],
    'Verify that the file exists in your project file tree and that the path in your code matches the file name exactly.',
    '\\includegraphics[width=\\linewidth]{figures/plot.png}',
    'LaTeX_Error:_File_not_found',
    [/file [`'](.+?)['] not found/i, /i can't find file [`'](.+?)[']/i],
  ),
  defineRule(
    'ENVIRONMENT_MISMATCH',
    'Environment Ended Mismatch',
    'An environment \\begin{A} was closed with \\end{B}, or an inner environment was not closed before closing the outer one.',
    [
      'Typo in the closing environment name inside \\end{...}.',
      'Missing a closing \\end{...} in a nested environment.',
    ],
    'Verify that each \\begin{...} has a matching \\end{...} with the exact same name and in proper nesting order.',
    '\\begin{equation}\n  E = mc^2\n\\end{equation}',
    'Environment_mismatch',
    [/\\begin\{([^}]+)\} (?:on input line \d+ )?ended by \\end\{([^}]+)\}/i],
  ),
  defineRule(
    'ENVIRONMENT_UNDEFINED',
    'Environment Undefined',
    'You are using an environment \\begin{env} whose definition LaTeX cannot find.',
    [
      'Typo in the environment name.',
      'Missing package that provides this environment (e.g. align requires amsmath).',
    ],
    'Add the package providing this environment in your preamble using \\usepackage{...}.',
    '\\usepackage{amsmath} % For \\begin{align}',
    'LaTeX_Error:_Environment_undefined',
    [/environment (.+?) undefined/i],
  ),
  defineRule(
    'EXTRA_ALIGNMENT_TAB',
    'Extra Alignment Tab &',
    'The number of ampersands (&) in a table row or matrix exceeds the number of defined columns.',
    [
      'In a 3-column table {c|c|c}, typing 3 or more "&" characters on the same row (creating 4+ columns).',
      'Unescaped ampersand "&" in plain text instead of "\\&".',
    ],
    'Reduce the number of "&" characters to match the table specification, or use "\\&" for plain-text ampersands.',
    'AT\\&T Company or \\begin{tabular}{cc} A & B \\\\ \\end{tabular}',
    'Extra_alignment_tab',
    [/extra alignment tab has been changed to/i, /extra alignment tab/i],
  ),
  defineRule(
    'NO_LINE_HERE_TO_END',
    "There's No Line Here to End",
    'The newline command "\\\\" was placed where no line exists to break, such as at the very start of a paragraph or immediately after a section heading.',
    [
      'Using "\\\\" to force vertical spacing between paragraphs instead of leaving an empty line or using \\vspace.',
      'Placing "\\\\" immediately after \\section{} or \\begin{center}.',
    ],
    'Remove "\\\\" at the paragraph start. Use a blank line to separate paragraphs or \\vspace{1em} for vertical spacing.',
    '% Correct:\nFirst paragraph.\n\nSecond paragraph.',
    "There's_no_line_here_to_end",
    [/there's no line here to end/i],
  ),
  defineRule(
    'CANNOT_BE_USED_IN_PREAMBLE',
    'Can Be Used Only in Preamble',
    'A document configuration command (such as \\usepackage or \\documentclass) was placed after \\begin{document}.',
    [
      'Declaring \\usepackage after document content has already started.',
      'Accidentally pasting another full LaTeX document into the current file.',
    ],
    'Move all \\usepackage commands above the \\begin{document} line.',
    '\\documentclass{article}\n\\usepackage{amsmath} % Before \\begin{document}\n\\begin{document}',
    'Can_be_used_only_in_preamble',
    [/can be used only in preamble/i],
  ),
  defineRule(
    'COMMAND_ALREADY_DEFINED',
    'Command Already Defined',
    'You are defining \\newcommand{\\foo}{...}, but \\foo has already been defined by LaTeX or another loaded package.',
    [
      'Command name collides with a previously loaded package.',
      'Defining the same custom command twice in the document.',
    ],
    'Choose a different command name, or use \\renewcommand{\\foo}{...} if you intentionally want to overwrite the existing definition.',
    '\\renewcommand{\\mycmd}{new definition}',
    'Command_already_defined',
    [/command (.+?) already defined/i],
  ),
  defineRule(
    'UNBALANCED_BRACES',
    'Unbalanced Braces',
    'There is a mismatch between opening "{" and closing "}" curly braces in your code.',
    [
      'Forgot to close a brace for a command argument (e.g. \\textbf{bold text).',
      'Stray extra "}" typed by accident.',
    ],
    'Inspect the braces around the line reported and ensure every opening brace has a matching closing brace.',
    '\\textbf{bold text}',
    'Unbalanced_braces',
    [/extra \}, or forgotten \$/i, /too many \}'s/i, /missing \} inserted/i],
  ),
  defineRule(
    'RUNAWAY_ARGUMENT',
    'Runaway Argument',
    'A macro argument or group reached the end of a paragraph or file without a matching closing brace "}".',
    [
      'Missing closing curly brace "}" on a command (e.g. \\textbf{hello or \\caption{...).',
      'A blank line accidentally placed inside a non-long macro argument.',
    ],
    'Check the line and preceding paragraph for an unclosed "{" and add the matching "}".',
    '\\textbf{bold text}',
    'Runaway_argument',
    [/runaway argument/i],
  ),
  defineRule(
    'CORRUPTED_AUX_FILE',
    'Corrupted Auxiliary File',
    'The auxiliary (.aux) file was interrupted during a previous compile pass, preventing cross-references or citations from loading.',
    [
      'The previous compilation was aborted abruptly or ran out of memory.',
      'An invalid character in a section heading corrupted the .aux file.',
    ],
    'Click "Clear cached files" and recompile the project from scratch.',
    'Clear cached .aux, .bbl, and .out files, then recompile.',
    'File_ended_while_scanning_use_of',
    [
      /\.aux[\s\S]*file ended while scanning use of/i,
      /file ended while scanning use of/i,
    ],
  ),
  defineRule(
    'MISSING_BEGIN_DOCUMENT',
    'Missing \\begin{document}',
    'Text or printable content was encountered before \\begin{document}, or the main file does not contain a \\begin{document} declaration.',
    [
      'Plain text accidentally typed in the preamble before \\begin{document}.',
      'Wrong file set as the Main document (compiling a chapter subfile instead of main.tex).',
    ],
    'Ensure printable text appears after \\begin{document}, or select your root .tex file as Main document.',
    '\\documentclass{article}\n\\begin{document}\nContent here\n\\end{document}',
    'Missing_\\begin{document}',
    [/missing \\begin\{document\}/i],
  ),
  defineRule(
    'USEPACKAGE_BEFORE_DOCUMENTCLASS',
    '\\usepackage Before \\documentclass',
    'A \\usepackage command was placed before \\documentclass{...}. In LaTeX, the document class must be declared first before loading packages.',
    [
      'Inserting \\usepackage{...} at the very top of the file above \\documentclass{...}.',
      'Pasting package declarations at line 1 without a newline before \\documentclass{...}.',
    ],
    'Move all \\usepackage{...} commands below \\documentclass{...} and above \\begin{document}.',
    '\\documentclass{article}\n\\usepackage[T5]{fontenc}\n\\begin{document}',
    '',
    [/\\usepackage\s+before\s+\\documentclass/i],
  ),
  defineRule(
    'BIB_SYNTAX_ERROR',
    'Bibliography Entry Syntax Error',
    'BibTeX or Biber encountered malformed syntax in a .bib entry (missing comma, unclosed brace/quote, or broken crossref).',
    [
      'Missing trailing comma at the end of a field line inside @article{...}.',
      'Unbalanced "{" / "}" or unescaped quote in a BibTeX field.',
    ],
    'Inspect the reported .bib line for missing commas between fields and balanced braces.',
    '@article{key2025,\n  author = {Doe, Jane},\n  title  = {Sample Paper},\n  year   = {2025}\n}',
    '',
    [
      /i was expecting a [`',]/i,
      /illegal, another entry/i,
      /you're missing a field name/i,
      /a bad cross reference/i,
    ],
  ),
  defineRule(
    'BIB_DUPLICATE_KEY',
    'Duplicate Bibliography Key',
    'Two entries in your .bib file(s) share the exact same citation key.',
    [
      'Importing or pasting the same BibTeX entry twice.',
      'Two references across different .bib files sharing one cite key.',
    ],
    'Remove the duplicate entry or rename one of the keys so every citation key is unique.',
    '@article{doe2025a, ...}',
    '',
    [/repeated(?:\s+bib(?:tex)?)?\s+entry/i, /duplicate entry key/i],
  ),
  defineRule(
    'EMERGENCY_STOP',
    'Emergency Stop',
    'The LaTeX engine encountered a fatal error from which it cannot recover and halted the compilation.',
    [
      'Missing required file in nonstopmode.',
      'Infinite recursion in a custom macro definition.',
      'Severe TeX syntax error.',
    ],
    'Check the error messages immediately preceding the Emergency Stop line in the log to find the root cause.',
    'Check the error lines preceding the Emergency Stop message in the raw log.',
    'Emergency_stop',
    [/! emergency stop/i, /emergency stop/i],
  ),
  defineRule(
    'OVERFULL_HBOX',
    'Overfull \\hbox',
    'A line of text, table, or equation is too wide and extends past the right margin of the page.',
    [
      'A long unbroken word or URL that cannot be automatically hyphenated.',
      'An image or table wider than \\textwidth.',
    ],
    'Add \\usepackage{microtype} to improve word justification, or use \\resizebox{\\textwidth}{!}{...} for wide tables and graphics.',
    '\\includegraphics[width=\\linewidth]{image.png}',
    'Overfull_hbox',
    [/overfull \\hbox/i],
  ),
  defineRule(
    'UNDERFULL_HBOX',
    'Underfull \\hbox',
    'LaTeX was unable to stretch or justify the line evenly, resulting in excessive gaps between words.',
    [
      'Forced line breaks using "\\\\" in regular paragraphs.',
      'A paragraph that is too short with words that cannot be hyphenated.',
    ],
    'Avoid forcing line breaks with "\\\\"; allow LaTeX to justify paragraphs naturally.',
    'Write continuous text paragraphs without forced breaks.',
    'Underfull_hbox',
    [/underfull \\hbox/i],
  ),
  defineRule(
    'UNDEFINED_REFERENCE',
    'Undefined Reference',
    'A \\ref{label} command references a label that does not exist in any \\label{label} statement.',
    [
      'The document requires a second compilation pass to resolve cross-references.',
      'Mismatched label key between \\ref and \\label.',
    ],
    'Ensure the label keys match exactly and recompile to synchronize the .aux file.',
    '\\label{sec:intro}\n... As discussed in Section~\\ref{sec:intro}',
    'Undefined_reference',
    [
      /reference [`'](.+?)['] on page \d+ undefined/i,
      /there were undefined references/i,
    ],
  ),
  defineRule(
    'UNDEFINED_CITATION',
    'Undefined Citation',
    'A \\cite{key} command references an entry that does not exist in your bibliography (.bib) file.',
    [
      'BibTeX or Biber has not processed the bibliography yet.',
      'Mismatched citation key in the .bib file.',
      'Missing \\bibliography{...} or \\addbibresource{...} command.',
    ],
    'Verify that the citation key exists in your .bib file and that the bibliography file is properly linked.',
    '\\cite{vaswani2017attention}',
    'Undefined_citation',
    [
      /citation [`'](.+?)['] on page \d+ undefined/i,
      /there were undefined citations/i,
    ],
  ),
];

export class LatexErrorCatalog {
  private readonly rules: readonly RuleDefinition[] = CATALOG_RULES;

  private static readonly CODE_ALIASES: Record<string, string> = {
    UNMATCHED_CLOSING_BRACE: 'UNBALANCED_BRACES',
    UNCLOSED_OPENING_BRACE: 'UNBALANCED_BRACES',
    EXTRA_END_ENV: 'ENVIRONMENT_MISMATCH',
    MISMATCHED_ENV: 'ENVIRONMENT_MISMATCH',
    UNCLOSED_ENV: 'ENVIRONMENT_MISMATCH',
    UNESCAPED_PERCENT: 'MISSING_MATH_DELIMITER',
    UNESCAPED_AMPERSAND: 'EXTRA_ALIGNMENT_TAB',
    UNESCAPED_UNDERSCORE: 'MISSING_MATH_DELIMITER',
    UNCLOSED_INLINE_MATH: 'MISSING_MATH_DELIMITER',
    COMMAND_TYPO: 'UNDEFINED_CONTROL_SEQUENCE',
    DEPRECATED_COMMAND: 'UNDEFINED_CONTROL_SEQUENCE',
    EMPTY_REFERENCE: 'UNDEFINED_REFERENCE',
    RETRACTED_CITATION: 'UNDEFINED_CITATION',
    UNDEFINED_MACRO: 'UNDEFINED_CONTROL_SEQUENCE',
  };

  public explain(message: string, context?: string): ErrorExplanationVo | null {
    const textToMatch = `${message} ${context || ''}`;
    for (const rule of this.rules) {
      for (const pattern of rule.patterns) {
        if (pattern.test(textToMatch)) return new ErrorExplanationVo(rule);
      }
    }
    return null;
  }

  public getByCode(code: string): ErrorExplanationVo | null {
    const normalized = code.trim().toUpperCase();
    const targetCode = LatexErrorCatalog.CODE_ALIASES[normalized] || normalized;
    const rule =
      this.rules.find((r) => r.code.toUpperCase() === targetCode) ??
      this.rules.find((r) => r.patterns.some((p) => p.test(code)));
    return rule ? new ErrorExplanationVo(rule) : null;
  }

  public resolveDiagnosticEnrichment(params: {
    message: string;
    context: string;
    existingCode?: string;
    existingExplanation?: ErrorExplanationVo;
    existingHighlight?: string;
    existingQuickFix?: QuickFixVo;
    includeQuickFix?: boolean;
  }): DiagnosticEnrichment {
    const { message, context } = params;
    const highlightCommand =
      params.existingHighlight || extractHighlightCommand(message, context);
    const explanation =
      params.existingExplanation ??
      this.explain(message, context) ??
      (params.existingCode
        ? (this.getByCode(params.existingCode) ?? undefined)
        : undefined);
    const quickFix =
      params.existingQuickFix ??
      (params.includeQuickFix ? resolveQuickFix(message, context) : undefined);

    const lowerMsg = message.toLowerCase();
    let code = params.existingCode || explanation?.code;
    let suggestion = explanation?.suggestedFix;

    if (lowerMsg.includes('undefined control sequence')) {
      code = params.existingCode || 'UNDEFINED_CONTROL_SEQUENCE';
      suggestion = `Command "${highlightCommand ?? 'this command'}" is undefined. Check spelling or add the required \\usepackage{...}.`;
    } else if (lowerMsg.includes('missing $ inserted')) {
      code = params.existingCode || 'MISSING_MATH_DELIMITER';
      suggestion =
        'Math characters or variables must be placed in a math environment ($...$ or \\[...\\]).';
    } else if (lowerMsg.includes('file') && lowerMsg.includes('not found')) {
      code = params.existingCode || 'FILE_NOT_FOUND';
      suggestion =
        'File, graphic, bibliography, or package not found. Verify the file path and extension.';
    }

    return { code, suggestion, explanation, highlightCommand, quickFix };
  }
}

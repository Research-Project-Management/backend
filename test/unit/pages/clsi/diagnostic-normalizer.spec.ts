import { postProcessDiagnostics } from '@/modules/pages/clsi/domain/log-parser/diagnostic.normalizer';
import type { CompilerDiagnostic } from '@/modules/pages/clsi/domain/ports';

const diagnostic = (
  code: string,
  message: string,
  line: number,
): CompilerDiagnostic => ({
  file: 'glyphtounicode.tex',
  line,
  message,
  context: message,
  severity: 'error',
  category: 'error',
  source: 'tex',
  code,
});

describe('LaTeX diagnostic cascade normalization', () => {
  it('keeps the root undefined command and hides generated follow-up errors', () => {
    const result = postProcessDiagnostics([
      diagnostic(
        'UNDEFINED_CONTROL_SEQUENCE',
        'Undefined control sequence.',
        7,
      ),
      diagnostic('MISSING_BEGIN_DOCUMENT', 'Missing \\begin{document}.', 7),
      diagnostic(
        'UNDEFINED_CONTROL_SEQUENCE',
        'Undefined control sequence.',
        8,
      ),
      diagnostic(
        'UNDEFINED_CONTROL_SEQUENCE',
        'Undefined control sequence.',
        9,
      ),
    ]);

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.code).toBe('UNDEFINED_CONTROL_SEQUENCE');
    expect(result.summary.suppressedCascadeCount).toBe(3);
    expect(result.summary.totalErrors).toBe(1);
  });
});

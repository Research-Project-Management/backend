// ============================================================================
// Pure Domain: Publication-Grade LaTeX Table Export (\textbf + \underline)
// ============================================================================

import type {
  MetricDirection,
  RunSummary,
} from '../../core/types/experiments.type';
import { resolveMetricDirection } from './metric-direction.domain';

export type LatexFormatStyle = 'booktabs' | 'ieee' | 'plain';

export interface LatexExportOptions {
  readonly style: LatexFormatStyle;
  readonly metricKeys: readonly string[];
  readonly caption?: string;
  readonly label?: string;
  readonly highlightBest?: boolean;
  readonly lowerIsBetterKeys?: readonly string[];
  readonly metricDirections?: Readonly<Record<string, MetricDirection>>;
}

interface LatexStrategy {
  readonly topRule: string;
  readonly midRule: string;
  readonly bottomRule: string;
}

const LATEX_STRATEGIES = {
  booktabs: {
    topRule: '\\toprule',
    midRule: '\\midrule',
    bottomRule: '\\bottomrule',
  },
  ieee: {
    topRule: '\\hline\\hline',
    midRule: '\\hline',
    bottomRule: '\\hline\\hline',
  },
  plain: { topRule: '\\hline', midRule: '\\hline', bottomRule: '\\hline' },
} as const satisfies Record<LatexFormatStyle, LatexStrategy>;

function escapeLatex(text: string): string {
  return text.replace(/([_%&#${}])/g, '\\$1');
}

export function exportRunsToLatex(
  runs: readonly RunSummary[],
  options: LatexExportOptions,
): string {
  const strategy = LATEX_STRATEGIES[options.style];
  const explicitLowerSet = options.lowerIsBetterKeys
    ? new Set(options.lowerIsBetterKeys.map((k) => k.toLowerCase()))
    : null;

  const bestByKey: Record<string, number> = {};
  const secondBestByKey: Record<string, number> = {};

  if (options.highlightBest !== false) {
    for (const key of options.metricKeys) {
      const vals = runs
        .map((r) => r.summaryMetrics[key])
        .filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        );
      if (vals.length === 0) continue;

      const direction: MetricDirection =
        options.metricDirections?.[key] ??
        (explicitLowerSet?.has(key.toLowerCase())
          ? 'minimize'
          : resolveMetricDirection(key, options.metricDirections));

      const sortedDistinct = Array.from(new Set(vals)).sort((a, b) =>
        direction === 'minimize' ? a - b : b - a,
      );
      if (sortedDistinct.length >= 1) {
        bestByKey[key] = sortedDistinct[0];
      }
      if (sortedDistinct.length >= 2) {
        secondBestByKey[key] = sortedDistinct[1];
      }
    }
  }

  const colSpec = `l${'r'.repeat(options.metricKeys.length)}`;
  const headerCells = ['Run', ...options.metricKeys.map(escapeLatex)].join(
    ' & ',
  );
  const bodyLines = runs.map((run) => {
    const cells = options.metricKeys.map((key) => {
      const val = run.summaryMetrics[key];
      if (typeof val !== 'number' || !Number.isFinite(val)) return '--';
      const formatted = val.toFixed(4);
      if (bestByKey[key] === val) {
        return `\\textbf{${formatted}}`;
      }
      if (secondBestByKey[key] === val) {
        return `\\underline{${formatted}}`;
      }
      return formatted;
    });
    return `${escapeLatex(run.name)} & ${cells.join(' & ')} \\\\`;
  });

  const caption = escapeLatex(options.caption ?? 'Experiment Results');
  const label = options.label ?? 'tab:experiment-results';

  return [
    '\\begin{table}[t]',
    '\\centering',
    `\\caption{${caption}}`,
    `\\label{${label}}`,
    `\\begin{tabular}{${colSpec}}`,
    strategy.topRule,
    `${headerCells} \\\\`,
    strategy.midRule,
    ...bodyLines,
    strategy.bottomRule,
    '\\end{tabular}',
    '\\end{table}',
  ].join('\n');
}

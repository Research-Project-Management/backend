// ============================================================================
// Pure Domain: Publication-Grade LaTeX Table Export (\textbf, \underline,
// Multi-Seed \mu \pm \sigma, siunitx & Welch/Bootstrap Significance Markers)
// ============================================================================

import { mean, sampleStandardDeviation } from 'simple-statistics';
import type {
  MetricDirection,
  ParamMap,
  RunSummary,
  ScalarValue,
} from '../../core/types/experiments.type';
import { resolveMetricDirection } from './metric-direction.domain';
import { compareSeedDistributions } from './statistics.domain';

export type LatexFormatStyle = 'booktabs' | 'standard';

/** Normalize legacy persisted/API values at the boundary. */
export function normalizeLatexFormatStyle(value: unknown): LatexFormatStyle {
  return value === 'booktabs' ? 'booktabs' : 'standard';
}

export interface LatexExportOptions {
  readonly style: LatexFormatStyle;
  readonly metricKeys: readonly string[];
  readonly caption?: string;
  readonly label?: string;
  readonly highlightBest?: boolean;
  readonly groupBySeed?: boolean;
  readonly useSiunitx?: boolean;
  readonly includeSignificance?: boolean;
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
  standard: { topRule: '\\hline', midRule: '\\hline', bottomRule: '\\hline' },
} as const satisfies Record<LatexFormatStyle, LatexStrategy>;

const SEED_KEYS = new Set(['seed', 'random_seed', 'trial_id']);

const LATEX_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '\\': '\\textbackslash{}',
  _: '\\_',
  '%': '\\%',
  '&': '\\&',
  '#': '\\#',
  $: '\\$',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

function escapeLatex(text: string): string {
  return text.replace(/[\\_%&#${}~^]/g, (ch) => LATEX_ESCAPE_MAP[ch] ?? ch);
}

function stripSeedSuffix(name: string): string {
  const cleaned = name
    .replace(/[-_\s]*(?:seed|s|trial)[-_\s=]*\d+$/i, '')
    .trim();
  return cleaned || name;
}

function nonSeedSignature(params: ParamMap): string {
  const clean: Record<string, ScalarValue> = {};
  for (const k of Object.keys(params).sort()) {
    if (!SEED_KEYS.has(k.toLowerCase())) {
      clean[k] = params[k];
    }
  }
  return JSON.stringify(clean);
}

function meanAndStd(vals: readonly number[]): { mean: number; std: number } {
  const n = vals.length;
  if (n === 0) return { mean: 0, std: 0 };
  const mutable = [...vals];
  const avg = mean(mutable);
  if (n < 2) return { mean: avg, std: 0 };
  return { mean: avg, std: sampleStandardDeviation(mutable) };
}

function resolveKeyDirection(
  key: string,
  options: LatexExportOptions,
  explicitLowerSet: Set<string> | null,
): MetricDirection {
  return (
    options.metricDirections?.[key] ??
    (explicitLowerSet?.has(key.toLowerCase())
      ? 'minimize'
      : resolveMetricDirection(key, options.metricDirections))
  );
}

function formatMeanStdCell(params: {
  mean: number;
  std: number;
  n: number;
  isBest: boolean;
  isSecondBest: boolean;
  sigMarker: string;
  useSiunitx: boolean;
}): string {
  const mStr = params.mean.toFixed(4);
  const sStr = params.std.toFixed(4);
  if (params.useSiunitx) {
    const core = params.n > 1 ? `\\num{${mStr} +- ${sStr}}` : `\\num{${mStr}}`;
    const styled = params.isBest
      ? `\\textbf{${core}}`
      : params.isSecondBest
        ? `\\underline{${core}}`
        : core;
    return params.sigMarker ? `${styled}$^{${params.sigMarker}}$` : styled;
  }

  const core = params.n > 1 ? `${mStr} \\pm ${sStr}` : mStr;
  const styled = params.isBest
    ? `\\mathbf{${core}}`
    : params.isSecondBest
      ? `\\underline{${mStr}}${params.n > 1 ? ` \\pm ${sStr}` : ''}`
      : core;
  return params.n > 1 ||
    params.isBest ||
    params.isSecondBest ||
    params.sigMarker
    ? `$${styled}${params.sigMarker ? `^{${params.sigMarker}}` : ''}$`
    : mStr;
}

function exportSeedGroupedLatex(
  runs: readonly RunSummary[],
  options: LatexExportOptions,
  explicitLowerSet: Set<string> | null,
): string {
  const strategy = LATEX_STRATEGIES[options.style];
  const groups: Array<{
    sig: string;
    label: string;
    isBaseline: boolean;
    runs: RunSummary[];
  }> = [];
  const bySig = new Map<string, (typeof groups)[number]>();

  for (const run of runs) {
    const sig = nonSeedSignature(run.hyperparameters);
    let grp = bySig.get(sig);
    if (!grp) {
      grp = {
        sig,
        label: stripSeedSuffix(run.name),
        isBaseline: run.isBaseline,
        runs: [],
      };
      bySig.set(sig, grp);
      groups.push(grp);
    }
    if (run.isBaseline) grp.isBaseline = true;
    grp.runs.push(run);
  }

  const baselineGrp = groups.find((g) => g.isBaseline) ?? groups[0] ?? null;
  const bestMeanByKey: Record<string, number> = {};
  const secondMeanByKey: Record<string, number> = {};

  const statsMatrix = new Map<
    string,
    Record<string, { vals: number[]; mean: number; std: number }>
  >();

  for (const grp of groups) {
    const rowMap: Record<
      string,
      { vals: number[]; mean: number; std: number }
    > = {};
    for (const key of options.metricKeys) {
      const vals = grp.runs
        .map((r) => r.summaryMetrics[key])
        .filter(
          (v): v is number => typeof v === 'number' && Number.isFinite(v),
        );
      const { mean, std } = meanAndStd(vals);
      rowMap[key] = { vals, mean: Number(mean.toFixed(6)), std };
    }
    statsMatrix.set(grp.sig, rowMap);
  }

  if (options.highlightBest !== false) {
    for (const key of options.metricKeys) {
      const means = groups
        .map((g) => statsMatrix.get(g.sig)?.[key])
        .filter((s): s is { vals: number[]; mean: number; std: number } =>
          Boolean(s && s.vals.length > 0),
        )
        .map((s) => s.mean);
      if (means.length === 0) continue;
      const dir = resolveKeyDirection(key, options, explicitLowerSet);
      const distinct = Array.from(new Set(means)).sort((a, b) =>
        dir === 'minimize' ? a - b : b - a,
      );
      if (distinct.length >= 1) bestMeanByKey[key] = distinct[0];
      if (distinct.length >= 2) secondMeanByKey[key] = distinct[1];
    }
  }

  let hasAnySigMarker = false;
  const bodyLines = groups.map((grp) => {
    const rowStats = statsMatrix.get(grp.sig) ?? {};
    const cells = options.metricKeys.map((key) => {
      const cellStat = rowStats[key];
      if (!cellStat || cellStat.vals.length === 0) return '--';

      let sigMarker = '';
      if (
        options.includeSignificance !== false &&
        baselineGrp &&
        grp.sig !== baselineGrp.sig
      ) {
        const baseVals = statsMatrix.get(baselineGrp.sig)?.[key]?.vals ?? [];
        const dir = resolveKeyDirection(key, options, explicitLowerSet);
        const cmp = compareSeedDistributions({
          metricKey: key,
          direction: dir,
          candidateValues: cellStat.vals,
          baselineValues: baseVals,
        });
        if (cmp.isSignificant) {
          sigMarker = cmp.significanceTier === 'p<0.01' ? '\\dagger' : '*';
          hasAnySigMarker = true;
        }
      }

      const isBest =
        options.highlightBest !== false && bestMeanByKey[key] === cellStat.mean;
      const isSecondBest =
        options.highlightBest !== false &&
        !isBest &&
        secondMeanByKey[key] === cellStat.mean;

      return formatMeanStdCell({
        mean: cellStat.mean,
        std: cellStat.std,
        n: cellStat.vals.length,
        isBest,
        isSecondBest,
        sigMarker,
        useSiunitx: Boolean(options.useSiunitx),
      });
    });

    const seedLabel =
      grp.runs.length > 1
        ? `${escapeLatex(grp.label)} ($n=${grp.runs.length}$)`
        : escapeLatex(grp.label);
    return `${seedLabel} & ${cells.join(' & ')} \\\\`;
  });

  const colSpec = `l${'r'.repeat(options.metricKeys.length)}`;
  const headerCells = ['Method', ...options.metricKeys.map(escapeLatex)].join(
    ' & ',
  );
  const caption = escapeLatex(
    options.caption ?? 'Multi-Seed Experiment Results',
  );
  const label = (options.label ?? 'tab:experiment-results').replace(
    /[\\{}\r\n%$&#_^~\s]+/g,
    '_',
  );

  return [
    ...(options.useSiunitx ? ['% Requires \\usepackage{siunitx}'] : []),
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
    ...(hasAnySigMarker
      ? [
          '\\\\[2pt]',
          "{\\footnotesize $^* p < 0.05$, $^\\dagger p < 0.01$ vs. baseline (Welch's $t$-test \\& 95\\% bootstrap CI).}",
        ]
      : []),
    '\\end{table}',
  ].join('\n');
}

export function exportRunsToLatex(
  runs: readonly RunSummary[],
  options: LatexExportOptions,
): string {
  const explicitLowerSet = options.lowerIsBetterKeys
    ? new Set(options.lowerIsBetterKeys.map((k) => k.toLowerCase()))
    : null;

  if (options.groupBySeed) {
    return exportSeedGroupedLatex(runs, options, explicitLowerSet);
  }

  const strategy = LATEX_STRATEGIES[options.style];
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

      const direction = resolveKeyDirection(key, options, explicitLowerSet);
      const sortedDistinct = Array.from(new Set(vals)).sort((a, b) =>
        direction === 'minimize' ? a - b : b - a,
      );
      if (sortedDistinct.length >= 1) bestByKey[key] = sortedDistinct[0];
      if (sortedDistinct.length >= 2) secondBestByKey[key] = sortedDistinct[1];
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
      const core = options.useSiunitx ? `\\num{${formatted}}` : formatted;
      if (bestByKey[key] === val) return `\\textbf{${core}}`;
      if (secondBestByKey[key] === val) return `\\underline{${core}}`;
      return core;
    });
    return `${escapeLatex(run.name)} & ${cells.join(' & ')} \\\\`;
  });

  const caption = escapeLatex(options.caption ?? 'Experiment Results');
  const label = (options.label ?? 'tab:experiment-results').replace(
    /[\\{}\r\n%$&#_^~\s]+/g,
    '_',
  );

  return [
    ...(options.useSiunitx ? ['% Requires \\usepackage{siunitx}'] : []),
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

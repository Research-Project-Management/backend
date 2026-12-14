// ============================================================================
// Pure Domain: Publication Figure Export (PGFPlots .tex & Archival Vector .svg)
// ============================================================================

import { mean, sampleStandardDeviation } from 'simple-statistics';
import type {
  ParamMap,
  RunSummary,
  ScalarValue,
} from '../../core/types/experiments.type';

export type FigureExportFormat = 'pgfplots' | 'svg';

export interface FigurePointInput {
  readonly runId: string;
  readonly key: string;
  readonly step: number;
  readonly value: number;
}

export interface FigureExportOptions {
  readonly metricKey: string;
  readonly format?: FigureExportFormat;
  readonly caption?: string;
  readonly label?: string;
  readonly xLabel?: string;
  readonly yLabel?: string;
  readonly groupBySeed?: boolean;
  readonly targetPath?: string;
}

export interface FigureExportResult {
  readonly content: string;
  readonly format: FigureExportFormat;
  readonly extension: 'tex' | 'svg';
  readonly seriesCount: number;
  readonly latexSnippet: string;
}

interface PlotSeries {
  readonly name: string;
  readonly points: ReadonlyArray<{
    readonly step: number;
    readonly mean: number;
    readonly std: number;
  }>;
}

const SEED_KEYS = new Set(['seed', 'random_seed', 'trial_id']);
const PALETTE_HEX = [
  '#0969DA',
  '#1A7F37',
  '#9A6700',
  '#CF222E',
  '#8250DF',
  '#57606A',
] as const;
const PGF_COLORS = [
  '{rgb,255:red,9;green,105;blue,218}',
  '{rgb,255:red,26;green,127;blue,55}',
  '{rgb,255:red,154;green,103;blue,0}',
  '{rgb,255:red,207;green,34;blue,46}',
  '{rgb,255:red,130;green,80;blue,223}',
  '{rgb,255:red,87;green,96;blue,106}',
] as const;

function escapeTex(raw: string): string {
  return raw
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&_#%${}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nonSeedConfigLabel(params: ParamMap, fallbackName: string): string {
  const parts: string[] = [];
  const keys = Object.keys(params)
    .filter((k) => !SEED_KEYS.has(k.toLowerCase()))
    .sort();
  for (const k of keys) {
    const val: ScalarValue = params[k];
    if (val !== null && val !== undefined) {
      parts.push(`${k}=${String(val)}`);
    }
  }
  return parts.length > 0 ? parts.join(', ') : fallbackName;
}

function buildPlotSeries(
  runs: readonly RunSummary[],
  points: readonly FigurePointInput[],
  metricKey: string,
  groupBySeed: boolean,
): readonly PlotSeries[] {
  const filtered = points.filter(
    (p) => p.key === metricKey && Number.isFinite(p.value),
  );
  const byRun = new Map<string, Array<{ step: number; value: number }>>();
  for (const pt of filtered) {
    const arr = byRun.get(pt.runId) ?? [];
    arr.push({ step: pt.step, value: pt.value });
    byRun.set(pt.runId, arr);
  }
  for (const arr of byRun.values()) {
    arr.sort((a, b) => a.step - b.step);
  }

  if (!groupBySeed) {
    return runs
      .map((r) => ({
        name: r.name,
        points: (byRun.get(r.id) ?? []).map((p) => ({
          step: p.step,
          mean: Number(p.value.toFixed(6)),
          std: 0,
        })),
      }))
      .filter((s) => s.points.length > 0);
  }

  const groups = new Map<string, { label: string; runIds: string[] }>();
  for (const r of runs) {
    if (!byRun.has(r.id)) continue;
    const label = nonSeedConfigLabel(r.hyperparameters, r.name);
    const existing = groups.get(label) ?? { label, runIds: [] };
    existing.runIds.push(r.id);
    groups.set(label, existing);
  }

  const out: PlotSeries[] = [];
  for (const grp of groups.values()) {
    const stepValues = new Map<number, number[]>();
    for (const rid of grp.runIds) {
      for (const pt of byRun.get(rid) ?? []) {
        const list = stepValues.get(pt.step) ?? [];
        list.push(pt.value);
        stepValues.set(pt.step, list);
      }
    }
    const steps = Array.from(stepValues.keys()).sort((a, b) => a - b);
    const agg = steps.map((step) => {
      const vals = stepValues.get(step)!;
      const avg = mean(vals);
      const std = vals.length > 1 ? sampleStandardDeviation(vals) : 0;
      return {
        step,
        mean: Number(avg.toFixed(6)),
        std: Number(std.toFixed(6)),
      };
    });
    if (agg.length > 0) {
      out.push({
        name:
          grp.runIds.length > 1
            ? `${grp.label} (n=${grp.runIds.length})`
            : grp.label,
        points: agg,
      });
    }
  }
  return out;
}

function renderPgfPlots(
  seriesList: readonly PlotSeries[],
  options: FigureExportOptions,
): string {
  const xLabel = escapeTex(options.xLabel?.trim() || 'Step');
  const yLabel = escapeTex(options.yLabel?.trim() || options.metricKey);
  const caption = escapeTex(
    options.caption?.trim() || `Training curve for ${options.metricKey}.`,
  );
  const label = (
    options.label?.trim() ||
    `fig:${options.metricKey.replace(/[^a-zA-Z0-9_-]+/g, '_')}`
  ).replace(/[\\{}\r\n%$&#_^~\s]+/g, '_');

  const colorDefs = seriesList
    .map(
      (_series, i) =>
        `\\definecolor{fluxseries${i}}{rgb}${PGF_COLORS[i % PGF_COLORS.length].replace(/^\{rgb,255:red,(\d+);green,(\d+);blue,(\d+)\}$/, (_m, r, g, b) => `{${(Number(r) / 255).toFixed(3)},${(Number(g) / 255).toFixed(3)},${(Number(b) / 255).toFixed(3)}}`)}`,
    )
    .join('\n');

  const plots: string[] = [];
  for (let i = 0; i < seriesList.length; i += 1) {
    const s = seriesList[i];
    const hasBand = s.points.some((p) => p.std > 0);
    if (hasBand && s.points.length >= 2) {
      const upper = s.points.map(
        (p) => `(${p.step},${(p.mean + p.std).toFixed(6)})`,
      );
      const lower = [...s.points]
        .reverse()
        .map((p) => `(${p.step},${(p.mean - p.std).toFixed(6)})`);
      plots.push(
        `    \\addplot[draw=none, fill=fluxseries${i}, fill opacity=0.14, forget plot] coordinates { ${[...upper, ...lower].join(' ')} } -- cycle;`,
      );
    }
    const coords = s.points.map((p) => `(${p.step},${p.mean})`).join(' ');
    plots.push(
      `    \\addplot[color=fluxseries${i}, line width=1.1pt, no markers] coordinates { ${coords} };`,
      `    \\addlegendentry{${escapeTex(s.name)}}`,
    );
  }

  return [
    '% Auto-generated by Flux Experiments (requires \\usepackage{pgfplots})',
    '\\begin{figure}[htbp]',
    '  \\centering',
    colorDefs,
    '  \\begin{tikzpicture}',
    '  \\begin{axis}[',
    '    width=0.88\\linewidth,',
    '    height=5.6cm,',
    `    xlabel={${xLabel}},`,
    `    ylabel={${yLabel}},`,
    '    grid=major,',
    '    grid style={dashed, gray!25},',
    '    legend pos=outer north east,',
    '    legend style={font=\\footnotesize, draw=gray!30},',
    '    tick label style={font=\\footnotesize}',
    '  ]',
    ...plots,
    '  \\end{axis}',
    '  \\end{tikzpicture}',
    `  \\caption{${caption}}`,
    `  \\label{${label}}`,
    '\\end{figure}',
    '',
  ].join('\n');
}

function renderSvgFigure(
  seriesList: readonly PlotSeries[],
  options: FigureExportOptions,
): string {
  const width = 640;
  const height = 340;
  const padL = 62;
  const padR = 24;
  const padT = 28;
  const padB = 56;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allPts = seriesList.flatMap((s) => s.points);
  const minX = allPts.length > 0 ? Math.min(...allPts.map((p) => p.step)) : 0;
  const maxX = allPts.length > 0 ? Math.max(...allPts.map((p) => p.step)) : 1;
  const minY =
    allPts.length > 0 ? Math.min(...allPts.map((p) => p.mean - p.std)) : 0;
  const maxY =
    allPts.length > 0 ? Math.max(...allPts.map((p) => p.mean + p.std)) : 1;

  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const toX = (s: number) => padL + ((s - minX) / spanX) * plotW;
  const toY = (v: number) => padT + plotH - ((v - minY) / spanY) * plotH;

  const layers: string[] = [];
  for (let i = 0; i < seriesList.length; i += 1) {
    const s = seriesList[i];
    const color = PALETTE_HEX[i % PALETTE_HEX.length];
    if (s.points.some((p) => p.std > 0) && s.points.length >= 2) {
      const upper = s.points.map(
        (p) => `${toX(p.step).toFixed(1)},${toY(p.mean + p.std).toFixed(1)}`,
      );
      const lower = [...s.points]
        .reverse()
        .map(
          (p) => `${toX(p.step).toFixed(1)},${toY(p.mean - p.std).toFixed(1)}`,
        );
      layers.push(
        `  <polygon points="${[...upper, ...lower].join(' ')}" fill="${color}" fill-opacity="0.14" />`,
      );
    }
    const poly = s.points
      .map((p) => `${toX(p.step).toFixed(1)},${toY(p.mean).toFixed(1)}`)
      .join(' ');
    layers.push(
      `  <polyline fill="none" stroke="${color}" stroke-width="2" points="${poly}" />`,
    );
  }

  const legend = seriesList
    .map((s, i) => {
      const lx = padL + (i % 3) * 185;
      const ly = height - 16;
      const color = PALETTE_HEX[i % PALETTE_HEX.length];
      return `  <g transform="translate(${lx},${ly})"><line x1="0" y1="-4" x2="14" y2="-4" stroke="${color}" stroke-width="2"/><text x="18" y="0" font-family="monospace" font-size="10" fill="#212121">${escapeXml(s.name.slice(0, 22))}</text></g>`;
    })
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `  <rect width="${width}" height="${height}" fill="#FFFFFF" />`,
    `  <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#E4E4E4" />`,
    ...layers,
    `  <text x="${padL + plotW / 2}" y="${padT + plotH + 24}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#212121">${escapeXml(options.xLabel || 'Step')}</text>`,
    `  <text x="16" y="${padT + plotH / 2}" text-anchor="middle" transform="rotate(-90 16 ${padT + plotH / 2})" font-family="sans-serif" font-size="11" fill="#212121">${escapeXml(options.yLabel || options.metricKey)}</text>`,
    legend,
    '</svg>',
    '',
  ].join('\n');
}

export function exportRunsToFigure(
  runs: readonly RunSummary[],
  points: readonly FigurePointInput[],
  options: FigureExportOptions,
): FigureExportResult {
  const format: FigureExportFormat =
    options.format === 'svg' ? 'svg' : 'pgfplots';
  const extension = format === 'svg' ? 'svg' : 'tex';
  const series = buildPlotSeries(
    runs,
    points,
    options.metricKey,
    Boolean(options.groupBySeed),
  );
  const slug = options.metricKey.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'curve';
  const relPath = (options.targetPath?.trim() || `figures/${slug}.${extension}`)
    .replace(/^\/+/, '')
    .replace(/[\\{}\r\n%$&#^~]+/g, '_');
  const label = (options.label?.trim() || `fig:${slug}`).replace(
    /[\\{}\r\n%$&#_^~\s]+/g,
    '_',
  );
  const caption =
    options.caption?.trim() ||
    `Empirical convergence curve (${options.metricKey}).`;

  const content =
    format === 'svg'
      ? renderSvgFigure(series, options)
      : renderPgfPlots(series, options);

  const latexSnippet =
    format === 'pgfplots'
      ? `\\input{${relPath}}`
      : [
          '\\begin{figure}[htbp]',
          '  \\centering',
          `  \\includegraphics[width=0.85\\linewidth]{${relPath}}`,
          `  \\caption{${escapeTex(caption)}}`,
          `  \\label{${label}}`,
          '\\end{figure}',
        ].join('\n');

  return {
    content,
    format,
    extension,
    seriesCount: series.length,
    latexSnippet,
  };
}

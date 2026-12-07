import * as crypto from 'node:crypto';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { PageService, StructureService } from '@/modules/pages';
import {
  asExperimentId,
  asRunId,
  type MetricDirection,
  parseMetricMap,
  parseParamMap,
  type RunSummary,
} from '../core/types/experiments.type';
import {
  compareRuns,
  type CompareRunsOptions,
} from './domain/analytics.domain';
import {
  exportRunsToFigure,
  type FigureExportFormat,
  type FigureExportOptions,
} from './domain/figure-export.domain';
import {
  exportRunsToLatex,
  type LatexExportOptions,
} from './domain/latex-export.domain';
import { exportRunsToLatexMacros } from './domain/latex-macros.domain';
import { downsampleLttb } from './domain/lttb.domain';
import { evaluateManuscriptSyncDrift } from './domain/manuscript-drift.domain';
import { RunRepository } from './run.repository';
import { RunService } from './run.service';

function toRunSummary(row: {
  id: string;
  experimentId: string;
  name: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  isBaseline: boolean;
  isSota: boolean;
  hyperparameters: unknown;
  summaryMetrics: unknown;
}): RunSummary {
  return {
    id: asRunId(row.id),
    experimentId: asExperimentId(row.experimentId),
    name: row.name,
    status: row.status,
    isBaseline: row.isBaseline,
    isSota: row.isSota,
    hyperparameters: parseParamMap(row.hyperparameters),
    summaryMetrics: parseMetricMap(row.summaryMetrics),
  };
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly runRepo: RunRepository,
    @Optional()
    private readonly pageService?: PageService,
    @Optional()
    private readonly structureService?: StructureService,
    @Optional()
    private readonly runService?: RunService,
  ) {}

  async compare(
    spaceId: string,
    runIds: readonly string[],
    options?: CompareRunsOptions,
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    return compareRuns(rows.map(toRunSummary), options);
  }

  async exportLatex(
    spaceId: string,
    runIds: readonly string[],
    options: LatexExportOptions,
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const latex = exportRunsToLatex(rows.map(toRunSummary), options);
    return { latex, runCount: rows.length };
  }

  async syncLatexToPage(
    spaceId: string,
    userId: string,
    pageId: string,
    runIds: readonly string[],
    options: LatexExportOptions & { targetPath?: string },
  ) {
    if (!this.pageService || !this.structureService) {
      throw new BadRequestException(
        'Pages manuscript integration is unavailable',
      );
    }

    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const latex = exportRunsToLatex(rows.map(toRunSummary), options);
    const runCount = rows.length;
    const primaryExpId = rows[0]?.experimentId ?? null;

    const labelSlug =
      (options.label ?? 'tab:results')
        .replace(/^tab:/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'exp_results';

    const rawPath = options.targetPath?.trim() || `tables/${labelSlug}.tex`;
    const cleanRelPath = rawPath.replace(/^\/+/, '').endsWith('.tex')
      ? rawPath.replace(/^\/+/, '')
      : `${rawPath.replace(/^\/+/, '')}.tex`;
    const normalizedPath = `/${cleanRelPath}`;

    const existingNode = await this.structureService.getNodeByPath(
      spaceId,
      normalizedPath,
      pageId,
    );

    let docId: string | null = null;
    let created = false;
    let action: 'created' | 'updated' = 'updated';

    if (existingNode?.docId) {
      await this.pageService.updatePageContent(
        existingNode.docId,
        { content: latex },
        spaceId,
      );
      docId = existingNode.docId;
      created = false;
      action = 'updated';
    } else {
      const createdFile = await this.pageService.createPageFile(
        pageId,
        { name: cleanRelPath, title: cleanRelPath, content: latex },
        spaceId,
      );
      docId =
        createdFile && typeof createdFile === 'object' && 'id' in createdFile
          ? String((createdFile as { id: unknown }).id)
          : null;
      created = true;
      action = 'created';
    }

    const contentHash = sha256Hex(latex);
    let syncRecordId: string | null = null;
    if (typeof this.runRepo.upsertManuscriptSync === 'function') {
      const syncRec = await this.runRepo.upsertManuscriptSync({
        spaceId,
        experimentId: primaryExpId,
        pageId,
        docId,
        targetPath: cleanRelPath,
        tableLabel: options.label ?? `tab:${labelSlug}`,
        runIds: rows.map((r) => r.id),
        metricKeys: [...options.metricKeys],
        optionsJson: {
          style: options.style,
          caption: options.caption ?? null,
          highlightBest: options.highlightBest !== false,
          groupBySeed: Boolean(options.groupBySeed),
          useSiunitx: Boolean(options.useSiunitx),
          includeSignificance: options.includeSignificance !== false,
          metricDirections: { ...(options.metricDirections ?? {}) },
        },
        contentHash,
        syncedById: userId,
      });
      syncRecordId = syncRec.id;
    }

    return {
      syncId: syncRecordId,
      artifactType: 'table' as const,
      pageId,
      docId,
      fileId: docId,
      path: cleanRelPath,
      filePath: cleanRelPath,
      created,
      action,
      runCount,
      contentHash,
      latex,
    };
  }

  private async loadDownsampledFigurePoints(
    runIds: readonly string[],
    metricKey: string,
    maxPoints = 300,
  ) {
    const raw = this.runService
      ? await this.runService.listPointsForRuns(runIds, [metricKey], maxPoints)
      : typeof this.runRepo.listMetricsForRunsM4 === 'function'
        ? await this.runRepo.listMetricsForRunsM4(
            runIds,
            [metricKey],
            maxPoints,
          )
        : await this.runRepo.listMetricsForRuns(runIds, [metricKey]);

    const byRun = new Map<string, Array<{ step: number; value: number }>>();
    for (const pt of raw) {
      if (pt.key !== metricKey || !Number.isFinite(pt.value)) continue;
      const list = byRun.get(pt.runId) ?? [];
      list.push({ step: pt.step, value: pt.value });
      byRun.set(pt.runId, list);
    }

    const out: Array<{
      runId: string;
      key: string;
      step: number;
      value: number;
    }> = [];
    for (const [runId, pts] of byRun.entries()) {
      pts.sort((a, b) => a.step - b.step);
      const down = downsampleLttb(pts, maxPoints);
      for (const p of down) {
        out.push({ runId, key: metricKey, step: p.step, value: p.value });
      }
    }
    return out;
  }

  async exportFigure(
    spaceId: string,
    runIds: readonly string[],
    options: FigureExportOptions & { maxPoints?: number },
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const summaries = rows.map(toRunSummary);
    const points = await this.loadDownsampledFigurePoints(
      summaries.map((s) => s.id),
      options.metricKey,
      options.maxPoints ?? 300,
    );
    const fig = exportRunsToFigure(summaries, points, options);
    return {
      ...fig,
      runCount: summaries.length,
    };
  }

  async syncFigureToPage(
    spaceId: string,
    userId: string,
    pageId: string,
    runIds: readonly string[],
    options: FigureExportOptions & { targetPath?: string; maxPoints?: number },
  ) {
    if (!this.pageService || !this.structureService) {
      throw new BadRequestException(
        'Pages manuscript integration is unavailable',
      );
    }

    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const summaries = rows.map(toRunSummary);
    const points = await this.loadDownsampledFigurePoints(
      summaries.map((s) => s.id),
      options.metricKey,
      options.maxPoints ?? 300,
    );

    const format: FigureExportFormat =
      options.format === 'svg' ? 'svg' : 'pgfplots';
    const ext = format === 'svg' ? 'svg' : 'tex';
    const labelSlug =
      (options.label ?? options.metricKey ?? 'curve')
        .replace(/^fig:/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'exp_curve';

    const rawPath = options.targetPath?.trim() || `figures/${labelSlug}.${ext}`;
    const cleanRelPath = rawPath.replace(/^\/+/, '').endsWith(`.${ext}`)
      ? rawPath.replace(/^\/+/, '')
      : `${rawPath.replace(/^\/+/, '').replace(/\.(tex|svg)$/i, '')}.${ext}`;
    const normalizedPath = `/${cleanRelPath}`;

    const fig = exportRunsToFigure(summaries, points, {
      ...options,
      format,
      targetPath: cleanRelPath,
      label: options.label ?? `fig:${labelSlug}`,
    });

    const existingNode = await this.structureService.getNodeByPath(
      spaceId,
      normalizedPath,
      pageId,
    );

    let docId: string | null = null;
    let action: 'created' | 'updated' = 'updated';

    if (existingNode?.docId) {
      await this.pageService.updatePageContent(
        existingNode.docId,
        { content: fig.content },
        spaceId,
      );
      docId = existingNode.docId;
      action = 'updated';
    } else {
      const createdFile = await this.pageService.createPageFile(
        pageId,
        { name: cleanRelPath, title: cleanRelPath, content: fig.content },
        spaceId,
      );
      docId =
        createdFile && typeof createdFile === 'object' && 'id' in createdFile
          ? String((createdFile as { id: unknown }).id)
          : null;
      action = 'created';
    }

    const contentHash = sha256Hex(fig.content);
    let syncRecordId: string | null = null;
    if (typeof this.runRepo.upsertManuscriptSync === 'function') {
      const syncRec = await this.runRepo.upsertManuscriptSync({
        spaceId,
        experimentId: rows[0]?.experimentId ?? null,
        pageId,
        docId,
        artifactType: 'figure',
        targetPath: cleanRelPath,
        tableLabel: options.label ?? `fig:${labelSlug}`,
        runIds: rows.map((r) => r.id),
        metricKeys: [options.metricKey],
        optionsJson: {
          format,
          caption: options.caption ?? null,
          xLabel: options.xLabel ?? null,
          yLabel: options.yLabel ?? null,
          groupBySeed: Boolean(options.groupBySeed),
          maxPoints: options.maxPoints ?? 300,
        },
        contentHash,
        syncedById: userId,
      });
      syncRecordId = syncRec.id;
    }

    return {
      syncId: syncRecordId,
      artifactType: 'figure' as const,
      pageId,
      docId,
      fileId: docId,
      path: cleanRelPath,
      filePath: cleanRelPath,
      action,
      runCount: summaries.length,
      seriesCount: fig.seriesCount,
      format: fig.format,
      contentHash,
      content: fig.content,
      latexSnippet: fig.latexSnippet,
    };
  }

  async listManuscriptSyncs(
    spaceId: string,
    filters: { pageId?: string; experimentId?: string; runId?: string },
  ) {
    if (typeof this.runRepo.listManuscriptSyncs !== 'function') {
      return [];
    }
    const records = await this.runRepo.listManuscriptSyncs({
      spaceId,
      ...filters,
    });

    const results = [];
    for (const rec of records) {
      const activeRows = await this.runRepo.findByIds(spaceId, rec.runIds);
      const activeSummaries = activeRows.map(toRunSummary);

      const optsObj = isRecord(rec.optionsJson) ? rec.optionsJson : {};
      const style =
        optsObj.style === 'ieee' || optsObj.style === 'plain'
          ? optsObj.style
          : 'booktabs';
      const metricDirections = isRecord(optsObj.metricDirections)
        ? (optsObj.metricDirections as Record<string, MetricDirection>)
        : undefined;

      const rawType = (rec as { artifactType?: string }).artifactType;
      const artifactType: 'table' | 'figure' | 'macros' =
        rawType === 'figure'
          ? 'figure'
          : rawType === 'macros'
            ? 'macros'
            : 'table';

      let regeneratedContentHash: string;
      if (artifactType === 'macros') {
        const regeneratedMacros = exportRunsToLatexMacros(activeSummaries, {
          metricKeys: rec.metricKeys,
          metricDirections,
        });
        regeneratedContentHash = sha256Hex(regeneratedMacros);
      } else if (artifactType === 'figure') {
        const metricKey = rec.metricKeys[0] ?? 'loss';
        const maxPoints =
          typeof optsObj.maxPoints === 'number' ? optsObj.maxPoints : 300;
        const points = await this.loadDownsampledFigurePoints(
          activeSummaries.map((s) => s.id),
          metricKey,
          maxPoints,
        );
        const regeneratedFig = exportRunsToFigure(activeSummaries, points, {
          metricKey,
          format: optsObj.format === 'svg' ? 'svg' : 'pgfplots',
          caption:
            typeof optsObj.caption === 'string' ? optsObj.caption : undefined,
          label: rec.tableLabel,
          xLabel:
            typeof optsObj.xLabel === 'string' ? optsObj.xLabel : undefined,
          yLabel:
            typeof optsObj.yLabel === 'string' ? optsObj.yLabel : undefined,
          groupBySeed: Boolean(optsObj.groupBySeed),
          targetPath: rec.targetPath,
        });
        regeneratedContentHash = sha256Hex(regeneratedFig.content);
      } else {
        const regeneratedLatex = exportRunsToLatex(activeSummaries, {
          style,
          metricKeys: rec.metricKeys,
          caption:
            typeof optsObj.caption === 'string' ? optsObj.caption : undefined,
          label: rec.tableLabel,
          highlightBest: optsObj.highlightBest !== false,
          groupBySeed: Boolean(optsObj.groupBySeed),
          useSiunitx: Boolean(optsObj.useSiunitx),
          includeSignificance: optsObj.includeSignificance !== false,
          metricDirections,
        });
        regeneratedContentHash = sha256Hex(regeneratedLatex);
      }

      const newerExpRows =
        rec.experimentId &&
        typeof this.runRepo.listActiveByExperiment === 'function'
          ? (
              await this.runRepo.listActiveByExperiment(
                spaceId,
                rec.experimentId,
              )
            ).filter((r) => r.updatedAt.getTime() > rec.syncedAt.getTime())
          : [];

      const drift = evaluateManuscriptSyncDrift({
        syncedRunIds: rec.runIds,
        metricKeys: rec.metricKeys,
        metricDirections,
        syncedContentHash: rec.contentHash,
        regeneratedContentHash,
        activeSyncedRuns: activeSummaries,
        allExperimentCompletedRuns: newerExpRows.map(toRunSummary),
      });

      results.push({
        id: rec.id,
        spaceId: rec.spaceId,
        experimentId: rec.experimentId,
        pageId: rec.pageId,
        docId: rec.docId,
        artifactType,
        targetPath: rec.targetPath,
        tableLabel: rec.tableLabel,
        runIds: rec.runIds,
        metricKeys: rec.metricKeys,
        syncedAt: rec.syncedAt,
        driftStatus: drift.driftStatus,
        driftSummary: drift.driftSummary,
        missingOrTrashedRunIds: drift.missingOrTrashedRunIds,
        candidateBetterRunIds: drift.candidateBetterRunIds,
      });
    }

    return results;
  }
}

import * as crypto from 'node:crypto';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PageService, StructureService } from '@/modules/pages';
import {
  asExperimentId,
  asRunId,
  type MetricDirection,
  parseMetricMap,
  parseParamMap,
  type RunSummary,
} from '../core/types/experiments.type';
import { AnalyticsService } from './analytics.service';
import { exportRunsToLatexMacros } from './domain/latex-macros.domain';
import { RunRepository } from './run.repository';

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

@Injectable()
export class ManuscriptMacrosService {
  constructor(
    private readonly runRepo: RunRepository,
    private readonly analyticsService: AnalyticsService,
    @Optional()
    private readonly pageService?: PageService,
    @Optional()
    private readonly structureService?: StructureService,
  ) {}

  async exportMacros(
    spaceId: string,
    runIds: readonly string[],
    options?: {
      metricKeys?: readonly string[];
      precision?: number;
      metricDirections?: Readonly<Record<string, MetricDirection>>;
    },
  ) {
    const rows = await this.runRepo.findByIds(spaceId, runIds);
    const latex = exportRunsToLatexMacros(rows.map(toRunSummary), options);
    return { latex, runCount: rows.length };
  }

  async syncMacrosToPage(params: {
    spaceId: string;
    userId: string;
    pageId: string;
    runIds: readonly string[];
    metricKeys?: readonly string[];
    targetPath?: string;
  }) {
    if (!this.pageService || !this.structureService) {
      throw new BadRequestException(
        'Pages manuscript integration is unavailable',
      );
    }

    const rows = await this.runRepo.findByIds(params.spaceId, params.runIds);
    const summaries = rows.map(toRunSummary);
    const latex = exportRunsToLatexMacros(summaries, {
      metricKeys: params.metricKeys,
    });
    const rawPath =
      params.targetPath?.trim() || 'tables/experiments_macros.tex';
    const cleanRelPath = rawPath.replace(/^\/+/, '').endsWith('.tex')
      ? rawPath.replace(/^\/+/, '')
      : `${rawPath.replace(/^\/+/, '')}.tex`;
    const normalizedPath = `/${cleanRelPath}`;

    const existingNode = await this.structureService.getNodeByPath(
      params.spaceId,
      normalizedPath,
      params.pageId,
    );

    let docId: string | null = null;
    if (existingNode?.docId) {
      await this.pageService.updatePageContent(
        existingNode.docId,
        { content: latex },
        params.spaceId,
      );
      docId = existingNode.docId;
    } else {
      const created = await this.pageService.createPageFile(
        params.pageId,
        { name: cleanRelPath, title: cleanRelPath, content: latex },
        params.spaceId,
      );
      docId = created.file?.id ?? null;
    }

    const contentHash = sha256Hex(latex);
    const discoveredKeys =
      params.metricKeys && params.metricKeys.length > 0
        ? [...params.metricKeys]
        : Array.from(
            new Set(summaries.flatMap((s) => Object.keys(s.summaryMetrics))),
          );

    if (typeof this.runRepo.upsertManuscriptSync === 'function') {
      await this.runRepo.upsertManuscriptSync({
        spaceId: params.spaceId,
        experimentId: rows[0]?.experimentId ?? null,
        pageId: params.pageId,
        docId,
        artifactType: 'macros' as 'table' | 'figure',
        targetPath: cleanRelPath,
        tableLabel: 'macros:experiments',
        runIds: summaries.map((s) => s.id),
        metricKeys: discoveredKeys,
        optionsJson: { artifactType: 'macros' } as Prisma.InputJsonObject,
        contentHash,
        syncedById: params.userId,
      });
    }

    return {
      pageId: params.pageId,
      fileId: docId ?? '',
      filePath: cleanRelPath,
      contentHash,
      latex,
    };
  }

  /**
   * Batch 1-click re-sync of every drifted experiment artifact (`table`, `figure`, `macros`)
   * bound to a manuscript `pageId`.
   */
  async syncAllDriftedForPage(params: {
    spaceId: string;
    userId: string;
    pageId: string;
  }) {
    const syncs = await this.analyticsService.listManuscriptSyncs(
      params.spaceId,
      { pageId: params.pageId },
    );
    const drifted = syncs.filter((s) => s.driftStatus !== 'up_to_date');
    const syncedPaths: string[] = [];

    for (const item of drifted) {
      if ((item.artifactType as string) === 'macros') {
        await this.syncMacrosToPage({
          spaceId: params.spaceId,
          userId: params.userId,
          pageId: params.pageId,
          runIds: item.runIds,
          metricKeys: item.metricKeys,
          targetPath: item.targetPath,
        });
        syncedPaths.push(item.targetPath);
      } else if (item.artifactType === 'figure') {
        await this.analyticsService.syncFigureToPage(
          params.spaceId,
          params.userId,
          params.pageId,
          item.runIds,
          {
            metricKey: item.metricKeys[0] ?? 'loss',
            format: item.targetPath.endsWith('.svg') ? 'svg' : 'pgfplots',
            label: item.tableLabel,
            groupBySeed: true,
            targetPath: item.targetPath,
          },
        );
        syncedPaths.push(item.targetPath);
      } else {
        await this.analyticsService.syncLatexToPage(
          params.spaceId,
          params.userId,
          params.pageId,
          item.runIds,
          {
            style: 'booktabs',
            metricKeys: item.metricKeys,
            label: item.tableLabel,
            groupBySeed: true,
            includeSignificance: true,
            highlightBest: true,
            targetPath: item.targetPath,
          },
        );
        syncedPaths.push(item.targetPath);
      }
    }

    return {
      pageId: params.pageId,
      syncedCount: syncedPaths.length,
      syncedPaths,
    };
  }
}

import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PageService, StructureService } from '@/modules/pages';
import type { MetricDirection } from '../core/types/experiments.type';
import { AnalyticsService, sha256Hex, toRunSummary } from './analytics.service';
import { exportRunsToLatexMacros } from './domain/latex-macros.domain';
import { EvaluationsRepository } from './evaluations.repository';
import { RunRepository } from './run.repository';

@Injectable()
export class PageMacrosService {
  constructor(
    private readonly runRepo: RunRepository,
    private readonly analyticsService: AnalyticsService,
    @Optional()
    private readonly pageService?: PageService,
    @Optional()
    private readonly structureService?: StructureService,
    @Optional()
    private readonly evalRepo?: EvaluationsRepository,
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
    precision?: number;
    targetPath?: string;
  }) {
    if (!this.pageService || !this.structureService) {
      throw new BadRequestException('Pages integration is unavailable');
    }

    const rows = await this.runRepo.findByIds(params.spaceId, params.runIds);
    const summaries = rows.map(toRunSummary);
    const latex = exportRunsToLatexMacros(summaries, {
      metricKeys: params.metricKeys,
      precision: params.precision,
    });
    const rawPath =
      params.targetPath?.trim() || 'tables/experiments_macros.tex';
    const cleanSegments = rawPath
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .split('/')
      .filter(Boolean);
    if (
      cleanSegments.length === 0 ||
      cleanSegments.some((s) => s === '.' || s === '..' || s.includes('\0'))
    ) {
      throw new BadRequestException('Invalid targetPath');
    }
    const joinedPath = cleanSegments.join('/');
    const cleanRelPath = joinedPath.endsWith('.tex')
      ? joinedPath
      : `${joinedPath}.tex`;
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

    if (this.evalRepo) {
      await this.evalRepo.upsertPageSync({
        spaceId: params.spaceId,
        experimentId: rows[0]?.experimentId ?? null,
        pageId: params.pageId,
        docId,
        artifactType: 'macros' as 'table' | 'figure',
        targetPath: cleanRelPath,
        tableLabel: 'macros:experiments',
        runIds: summaries.map((s) => s.id),
        metricKeys: discoveredKeys,
        optionsJson: {
          artifactType: 'macros',
          ...(typeof params.precision === 'number'
            ? { precision: params.precision }
            : {}),
        } as Prisma.InputJsonObject,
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
   * bound to a `pageId`.
   */
  async syncAllDriftedForPage(params: {
    spaceId: string;
    userId: string;
    pageId: string;
  }) {
    const syncs = await this.analyticsService.listPageSyncs(params.spaceId, {
      pageId: params.pageId,
    });
    const drifted = syncs.filter((s) => s.driftStatus !== 'up_to_date');
    const syncedPaths: string[] = [];

    for (const item of drifted) {
      const opts =
        'optionsJson' in item &&
        typeof item.optionsJson === 'object' &&
        item.optionsJson !== null
          ? (item.optionsJson as Record<string, unknown>)
          : {};
      if ((item.artifactType as string) === 'macros') {
        await this.syncMacrosToPage({
          spaceId: params.spaceId,
          userId: params.userId,
          pageId: params.pageId,
          runIds: item.runIds,
          metricKeys: item.metricKeys,
          precision:
            typeof opts.precision === 'number' ? opts.precision : undefined,
          targetPath: item.targetPath,
        });
        syncedPaths.push(item.targetPath);
      } else if (item.artifactType === 'figure') {
        const metricKey = item.metricKeys[0]?.trim();
        if (!metricKey) {
          throw new BadRequestException(
            `Cannot resync figure ${item.id}: no metric key is recorded`,
          );
        }
        await this.analyticsService.syncFigureToPage(
          params.spaceId,
          params.userId,
          params.pageId,
          item.runIds,
          {
            metricKey,
            format:
              opts.format === 'svg' || item.targetPath.endsWith('.svg')
                ? 'svg'
                : 'pgfplots',
            caption:
              typeof opts.caption === 'string' ? opts.caption : undefined,
            label: item.tableLabel,
            xLabel: typeof opts.xLabel === 'string' ? opts.xLabel : undefined,
            yLabel: typeof opts.yLabel === 'string' ? opts.yLabel : undefined,
            groupBySeed:
              typeof opts.groupBySeed === 'boolean' ? opts.groupBySeed : true,
            maxPoints:
              typeof opts.maxPoints === 'number' ? opts.maxPoints : 300,
            targetPath: item.targetPath,
          },
        );
        syncedPaths.push(item.targetPath);
      } else {
        const style = opts.style === 'booktabs' ? 'booktabs' : 'standard';
        const metricDirections =
          typeof opts.metricDirections === 'object' &&
          opts.metricDirections !== null &&
          !Array.isArray(opts.metricDirections)
            ? (opts.metricDirections as Record<string, MetricDirection>)
            : undefined;
        await this.analyticsService.syncLatexToPage(
          params.spaceId,
          params.userId,
          params.pageId,
          item.runIds,
          {
            style,
            metricKeys: item.metricKeys,
            caption:
              typeof opts.caption === 'string' ? opts.caption : undefined,
            label: item.tableLabel,
            groupBySeed:
              typeof opts.groupBySeed === 'boolean' ? opts.groupBySeed : true,
            useSiunitx: Boolean(opts.useSiunitx),
            includeSignificance: opts.includeSignificance !== false,
            highlightBest: opts.highlightBest !== false,
            metricDirections,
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

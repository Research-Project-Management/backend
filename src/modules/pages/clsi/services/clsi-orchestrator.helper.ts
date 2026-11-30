/**
 * modules/pages/clsi/services/clsi-orchestrator.helper.ts
 * Pre-compile flush barrier, Redis cache lookup, realtime compile:progress
 * payload formatting, and workspace coordinate resolution for ClsiService.
 */

import { Logger } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { WorkspaceCollectorService } from '@/modules/pages/core';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { ClsiMetrics } from '../adapters/metrics.adapter';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { CompilePipelineResult } from './compile.service';
import { CompileSourceService } from './compile-source.service';
import { OutputService } from './output.service';

type BaseCompileProgressPayload = Parameters<
  RealtimeFacade['broadcastCompileProgress']
>[1];

export interface EnrichedCompileProgressPayload
  extends BaseCompileProgressPayload {
  mainFile: string;
  triggeredByUserId?: string;
}

export async function tryResolveCachedCompileResult(params: {
  cache?: RedisCacheService;
  cacheKey: string;
  scratchWorkspaceId: string;
  effectiveSpaceId: string;
  targetPageId?: string;
  responseMode?: 'inline' | 'artifact';
  metricEngine: string;
  target: CompileTargetKey;
  signal: AbortSignal;
  outputService: OutputService;
  metrics: ClsiMetrics;
  logger: Logger;
}): Promise<CompilePipelineResult | null> {
  const {
    cache,
    cacheKey,
    scratchWorkspaceId,
    effectiveSpaceId,
    targetPageId,
    responseMode,
    metricEngine,
    target,
    signal,
    outputService,
    metrics,
    logger,
  } = params;

  if (!cache) return null;
  const cacheLookupStart = Date.now();
  const cached = await cache
    .get<CompilePipelineResult>(cacheKey)
    .catch((err: unknown) => {
      logger.warn(
        `CLSI Redis cache read failed (degrading to live compile): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    });
  if (
    !cached ||
    !cached.success ||
    (cached.diagnosticsSummary?.totalErrors ?? 0) !== 0
  ) {
    return null;
  }

  await outputService.syncCachedArtifactsToScratch(
    scratchWorkspaceId,
    cached,
    target,
    signal,
  );
  metrics.record({
    engine: metricEngine,
    durationMs: Math.max(1, Date.now() - cacheLookupStart),
    success: true,
    isCached: true,
    isTimeout: false,
    pdfSizeBytes: cached.pdf
      ? Buffer.byteLength(cached.pdf, 'base64')
      : (cached.pdfSizeBytes ?? 0),
  });
  return outputService.formatCompileResultForClient({
    result: cached,
    responseMode,
    spaceId: effectiveSpaceId,
    pageId: targetPageId,
    scratchWorkspaceId,
    target,
  });
}

export async function flushPreCompileWorkspace(params: {
  effectiveSpaceId: string;
  targetPageId?: string;
  dtoPageId?: string;
  compileSource: CompileSourceService;
  workspaceCollector?: WorkspaceCollectorService;
  realtimeService?: RealtimeFacade;
  logger: Logger;
}): Promise<void> {
  const {
    effectiveSpaceId,
    targetPageId,
    dtoPageId,
    compileSource,
    workspaceCollector,
    realtimeService,
    logger,
  } = params;

  if (!effectiveSpaceId || effectiveSpaceId.startsWith('adhoc-')) return;

  try {
    const pageDocIds = await compileSource.getPageDocIds(
      effectiveSpaceId,
      targetPageId || dtoPageId,
    );
    if (workspaceCollector) {
      if (pageDocIds.length > 0) {
        await workspaceCollector.flushDocs(effectiveSpaceId, pageDocIds);
      }
    } else if (realtimeService && !targetPageId) {
      await realtimeService.flushProjectBeforeCompile(effectiveSpaceId);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(
      `Pre-compile flush barrier encountered an error for space ${effectiveSpaceId}: ${msg}`,
    );
  }
}

export function broadcastPostCompileProgress(params: {
  realtimeService?: RealtimeFacade;
  spaceId: string;
  mainFile: string;
  userId?: string;
  finalResult: CompilePipelineResult;
  formatted: CompilePipelineResult;
}): void {
  const { realtimeService, spaceId, mainFile, userId, finalResult, formatted } =
    params;
  if (!realtimeService) return;

  const summary = finalResult.diagnosticsSummary
    ? {
        totalErrors: finalResult.diagnosticsSummary.totalErrors,
        totalWarnings: finalResult.diagnosticsSummary.totalWarnings,
        totalBadboxes: finalResult.diagnosticsSummary.totalBadboxes,
      }
    : undefined;
  const summaryLine = finalResult.success
    ? `[CLSI] Compilation of ${mainFile} succeeded in ${finalResult.durationMs}ms`
    : `[CLSI] Compilation of ${mainFile} failed: ${finalResult.error || 'See compiler logs'}`;

  const pdfUrl =
    formatted.success && 'pdfArtifactUrl' in formatted
      ? formatted.pdfArtifactUrl
      : undefined;
  const logArtifactUrl = formatted.logMeta?.logArtifactUrl;

  const progress: EnrichedCompileProgressPayload = {
    status: finalResult.success ? 'success' : 'failed',
    logs: [summaryLine],
    mainFile,
    ...(userId ? { triggeredByUserId: userId } : {}),
    ...(pdfUrl ? { pdfUrl } : {}),
    ...(summary ? { summary } : {}),
    ...(logArtifactUrl ? { logArtifactUrl } : {}),
  };
  realtimeService.broadcastCompileProgress(spaceId, progress);
}

export async function resolveWorkspaceScratchCoordinates(
  compileSource: CompileSourceService,
  spaceId?: string,
  pageId?: string,
): Promise<{
  effectiveSpaceId: string;
  targetPageId?: string;
  scratchId: string;
}> {
  const authorizedSpaceId =
    spaceId && spaceId !== 'default' && spaceId !== pageId
      ? spaceId
      : undefined;
  const { spaceId: resolvedSpaceId, pageId: resolvedPageId } =
    await compileSource.resolvePageCompileContext(
      {
        spaceId: authorizedSpaceId || spaceId,
        pageId: pageId || spaceId,
      },
      authorizedSpaceId,
    );
  const effectiveSpaceId =
    resolvedSpaceId && resolvedSpaceId !== 'default'
      ? resolvedSpaceId
      : spaceId || pageId || 'default';
  const targetPageId =
    resolvedPageId ||
    (pageId && pageId !== effectiveSpaceId ? pageId : undefined);
  const scratchId = targetPageId || pageId || effectiveSpaceId;
  return { effectiveSpaceId, targetPageId, scratchId };
}

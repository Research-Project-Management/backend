/**
 * modules/pages/docstore/services/search-replace.service.ts
 * Domain/Application service encapsulating project-wide full-text/regex search and batch replace
 * across page documents with DocstoreService contentHash integrity and Yjs live sync.
 */

import {
  Inject,
  Injectable,
  Logger,
  Optional,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, isUuid, mapWithConcurrency } from '@/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  PageDomainEventBus,
  resolveSpaceRootDocIds,
} from '@/modules/pages/core';
import { DocstoreService } from '../docstore.service';
import {
  type BoundedLineMatch,
  TextPatternMatcher,
  buildSearchRegex,
  replaceInText,
} from '../domain/text-replace';

export interface SearchDocumentsParams {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  fileIds?: string[];
  maxResults?: number;
  pageId?: string;
}

export interface ReplaceDocumentsParams {
  query: string;
  replaceWith: string;
  fileIds?: string[];
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  pageId?: string;
}

const DEFAULT_MAX_SEARCH_RESULTS = 500;
const HARD_CAP_SEARCH_RESULTS = 1_000;
const DOC_BATCH_CONCURRENCY = 8;

function clampSearchMaxResults(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_MAX_SEARCH_RESULTS;
  }
  return Math.min(Math.max(1, Math.floor(raw)), HARD_CAP_SEARCH_RESULTS);
}

@Injectable()
export class SearchReplaceService {
  private readonly logger = new Logger(SearchReplaceService.name);
  private readonly liveCollab: LiveCollaborationPort;

  constructor(
    private readonly prisma: PrismaService,
    private readonly docstoreService: DocstoreService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
    @Optional() private readonly domainEventBus?: PageDomainEventBus,
  ) {
    this.liveCollab = liveCollab ?? NOOP_LIVE_COLLABORATION;
  }

  private async syncLiveDoc(
    projectId: string,
    docId: string,
    lines: string[],
    rawContent: string,
  ): Promise<boolean> {
    try {
      return await this.liveCollab.applyExternalText(
        projectId,
        docId,
        lines.join('\n'),
        { mode: 'rebase', baseText: rawContent },
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to sync REST write into live session ${projectId}:${docId}: ${message}`,
      );
      return false;
    }
  }

  private async getHydratedDocLines(
    projectId: string,
    doc: { id: string; lines: unknown; inStorage?: boolean },
  ): Promise<string[]> {
    if (doc.inStorage) {
      const hydrated = await this.docstoreService
        .getDoc(projectId, doc.id)
        .catch(() => null);
      if (hydrated && Array.isArray(hydrated.lines)) {
        return hydrated.lines;
      }
    }
    if (Array.isArray(doc.lines)) {
      return doc.lines.filter(
        (item): item is string => typeof item === 'string',
      );
    }
    if (typeof doc.lines === 'string') {
      return doc.lines.split('\n');
    }
    return [];
  }

  public async searchDocuments(projectId: string, body: SearchDocumentsParams) {
    const query = body?.query || '';
    if (!query || !isUuid(projectId)) {
      return {
        query,
        totalFiles: 0,
        totalMatches: 0,
        results: [],
        truncated: false,
      };
    }

    let re: RegExp;
    try {
      re = buildSearchRegex(query, {
        caseSensitive: body?.caseSensitive,
        wholeWord: body?.wholeWord,
        useRegex: body?.useRegex,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BadRequestException(`Invalid search pattern: ${message}`);
    }

    try {
      const where: Prisma.PageDocWhereInput = {
        spaceId: projectId,
        deletedAt: null,
      };
      if (body?.pageId && isUuid(body.pageId)) {
        where.pageId = body.pageId;
      }
      if (Array.isArray(body?.fileIds) && body.fileIds.length > 0) {
        where.id = { in: body.fileIds.filter((id) => isUuid(id)) };
      }

      const targetDocIds =
        Array.isArray(body?.fileIds) && body.fileIds.length > 0
          ? body.fileIds.filter((id) => isUuid(id))
          : [];
      await this.liveCollab.flushDocs(projectId, targetDocIds).catch(() => []);

      const [docs, rootDocIds] = await Promise.all([
        this.prisma.pageDoc.findMany({
          where,
          take: 1000,
          select: {
            id: true,
            lastKnownPath: true,
            lines: true,
            inStorage: true,
            node: { select: { path: true } },
          },
        }),
        body?.pageId && isUuid(body.pageId) && this.prisma.page?.findMany
          ? Promise.resolve(
              this.prisma.page.findMany({
                where: { id: body.pageId, spaceId: projectId, deletedAt: null },
                select: { rootDocId: true },
              }),
            ).then(
              (rows) =>
                new Set(
                  rows
                    .map((r) => r.rootDocId)
                    .filter((id): id is string => Boolean(id)),
                ),
            )
          : resolveSpaceRootDocIds(this.prisma, projectId),
      ]);

      const maxResults = clampSearchMaxResults(body?.maxResults);
      const results = [];
      let totalMatches = 0;
      let truncated = false;

      const hydratedLinesByDocId = new Map<string, string[]>();
      const coldDocs = docs.filter((d) => d.inStorage);
      if (coldDocs.length > 1) {
        await mapWithConcurrency(coldDocs, DOC_BATCH_CONCURRENCY, async (d) => {
          const lines = await this.getHydratedDocLines(projectId, d);
          hydratedLinesByDocId.set(d.id, lines);
        });
      }

      for (const doc of docs) {
        if (truncated) break;
        const lines =
          hydratedLinesByDocId.get(doc.id) ??
          (await this.getHydratedDocLines(projectId, doc));
        const matches: BoundedLineMatch[] = [];

        for (let i = 0; i < lines.length; i++) {
          if (truncated) break;
          const lineStr = lines[i] || '';
          const { matches: lineMatches, hitLimit } =
            TextPatternMatcher.scanLine(
              lineStr,
              i + 1,
              re,
              maxResults - totalMatches,
            );
          for (const m of lineMatches) {
            matches.push(m);
            totalMatches++;
          }
          if (hitLimit) {
            truncated = true;
            break;
          }
        }

        if (matches.length > 0) {
          const docPath = doc.node?.path || doc.lastKnownPath || 'document.tex';
          const cleanPath = docPath.replace(/^\//, '');
          results.push({
            fileId: doc.id,
            fileName: cleanPath || 'document.tex',
            isMainFile:
              rootDocIds.has(doc.id) ||
              docPath === 'main.tex' ||
              cleanPath === 'main.tex',
            totalMatches: matches.length,
            matches,
          });
        }
      }

      return {
        query,
        totalFiles: results.length,
        totalMatches,
        results,
        truncated,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Project search failed for ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        query,
        totalFiles: 0,
        totalMatches: 0,
        results: [],
        truncated: false,
      };
    }
  }

  public async replaceDocuments(
    projectId: string,
    body: ReplaceDocumentsParams,
  ) {
    const query = body?.query;
    const replaceWith = body?.replaceWith ?? '';
    if (!isUuid(projectId)) {
      throw new BadRequestException('A valid UUID is required for projectId');
    }
    if (!query) {
      throw new BadRequestException('query is required');
    }
    const opts = {
      caseSensitive: Boolean(body?.caseSensitive),
      wholeWord: Boolean(body?.wholeWord),
      useRegex: Boolean(body?.useRegex),
    };
    try {
      buildSearchRegex(query, opts);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BadRequestException(`Invalid search pattern: ${message}`);
    }

    const where: Prisma.PageDocWhereInput = {
      spaceId: projectId,
      deletedAt: null,
    };
    if (body?.pageId && isUuid(body.pageId)) {
      where.pageId = body.pageId;
    }
    if (Array.isArray(body?.fileIds) && body.fileIds.length > 0) {
      where.id = { in: body.fileIds.filter((id) => isUuid(id)) };
    }

    const candidateIds = (
      await this.prisma.pageDoc.findMany({
        where,
        select: { id: true },
        take: 1000,
      })
    ).map((d) => d.id);
    if (candidateIds.length > 0) {
      await this.liveCollab.flushDocs(projectId, candidateIds);
    }

    const docs = await this.prisma.pageDoc.findMany({
      where: { id: { in: candidateIds } },
      select: {
        id: true,
        lines: true,
        version: true,
        rev: true,
        inStorage: true,
      },
      take: 1000,
    });

    const perDocOutcomes = await mapWithConcurrency(
      docs,
      DOC_BATCH_CONCURRENCY,
      async (doc) => {
        const docLines = await this.getHydratedDocLines(projectId, doc);
        const rawContent = docLines.join('\n');
        const { text: newContent, count } = replaceInText(
          rawContent,
          query,
          replaceWith,
          opts,
        );
        if (count === 0) {
          return { status: 'skipped' as const, docId: doc.id, count: 0 };
        }

        const lines = newContent.split('\n');
        try {
          const result = await this.docstoreService.updateDoc(
            projectId,
            doc.id,
            {
              lines,
              version: doc.version + 1,
              expectedRev: doc.rev,
            },
          );
          if (this.domainEventBus) {
            await this.domainEventBus.publish({
              type: 'page.document.mutated',
              projectId,
              docId: doc.id,
              lines,
              policy: { mode: 'rebase', baseText: rawContent },
              version: result.doc?.version ?? doc.version + 1,
              source: 'search-replace',
              occurredAt: Date.now(),
            });
          } else {
            await this.syncLiveDoc(projectId, doc.id, lines, rawContent);
          }

          if (this.eventEmitter) {
            try {
              this.eventEmitter.emit('pages.project.event', {
                projectId,
                event: 'doc:content-updated',
                payload: {
                  docId: doc.id,
                  version: result.doc?.version,
                  content: newContent,
                },
              });
            } catch (_emitErr: unknown) {
              // Event broadcast is non-blocking after Docstore commit
            }
          }

          return { status: 'updated' as const, docId: doc.id, count };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `Batch replace failed for doc ${doc.id}: ${message}`,
          );
          return { status: 'failed' as const, docId: doc.id, count: 0 };
        }
      },
    );

    let totalOccurrencesReplaced = 0;
    const affectedFileIds: string[] = [];
    const failedFileIds: string[] = [];

    for (const outcome of perDocOutcomes) {
      if (outcome.status === 'updated') {
        totalOccurrencesReplaced += outcome.count;
        affectedFileIds.push(outcome.docId);
      } else if (outcome.status === 'failed') {
        failedFileIds.push(outcome.docId);
      }
    }

    return {
      query,
      replaceWith,
      totalFilesAffected: affectedFileIds.length,
      totalOccurrencesReplaced,
      affectedFileIds,
      failedFileIds,
    };
  }
}

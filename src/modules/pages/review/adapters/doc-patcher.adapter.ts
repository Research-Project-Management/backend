import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  PageDomainEventBus,
  getRecordSpaceId,
} from '@/modules/pages/core';
import { DocstoreService, ScopeRepository } from '@/modules/pages/docstore';
import { PageService } from '@/modules/pages/page';
import { TrackChange } from '../domain/change.domain';
import { LinePatcher, type ReviewDecision } from '../domain/patcher.domain';
import { PatchConflictError } from '../domain/review.errors';
import { type TextRangeProps } from '../domain/text-range.domain';

export interface DocPatchOutcome {
  lines: string[];
  version: number;
  rev: number;
  spaceId: string;
}

export interface DocBatchPatchOutcome extends DocPatchOutcome {
  appliedIds: string[];
  skippedIds: string[];
}

const MAX_OCC_ATTEMPTS = 6;

function computeOccJitterMs(attempt: number): number {
  const base = Math.min(55, 15 * (attempt + 1));
  const spread = Math.max(1, 80 - base);
  return base + Math.floor(Math.random() * (spread + 1));
}

function extractStringLines(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
}

@Injectable()
export class DocPatcher {
  private readonly liveCollab: LiveCollaborationPort;

  constructor(
    private readonly docstoreService: DocstoreService,
    @Optional() private readonly pageService?: PageService,
    @Optional() private readonly scopeRepo?: ScopeRepository,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
    @Optional() private readonly domainEventBus?: PageDomainEventBus,
  ) {
    this.liveCollab =
      liveCollab && typeof liveCollab.flushDocs === 'function'
        ? liveCollab
        : NOOP_LIVE_COLLABORATION;
  }

  private isConflictError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const status = 'status' in err ? err.status : undefined;
    const statusCode = 'statusCode' in err ? err.statusCode : undefined;
    const name = 'name' in err ? err.name : undefined;
    return (
      status === 409 ||
      statusCode === 409 ||
      name === 'ConflictException' ||
      name === 'DocRevisionConflictException' ||
      name === 'DocModifiedError'
    );
  }

  private async resolveYjsRanges(
    docSpaceId: string,
    targetDocId: string,
    changes: readonly TrackChange[],
    referenceText: string,
  ): Promise<Map<string, TextRangeProps>> {
    const resolved = new Map<string, TextRangeProps>();
    if (this.liveCollab.isNoop) {
      return resolved;
    }

    const anchored = changes.filter(
      (change) => Boolean(change.anchorStart && change.anchorStart.byteLength > 0),
    );
    if (anchored.length === 0) {
      return resolved;
    }

    if (typeof this.liveCollab.resolveRelativeRangesBatch === 'function') {
      const batchItems = anchored.map((change) => ({
        id: change.id,
        startAnchorBase64: Buffer.from(change.anchorStart!).toString('base64'),
        endAnchorBase64:
          change.anchorEnd && change.anchorEnd.byteLength > 0
            ? Buffer.from(change.anchorEnd).toString('base64')
            : '',
        anchorStart: change.anchorStart,
        anchorEnd: change.anchorEnd,
      }));
      const batchMap = await Promise.resolve(
        this.liveCollab.resolveRelativeRangesBatch(
          docSpaceId,
          targetDocId,
          batchItems,
          referenceText,
        ),
      ).catch(() => null);
      if (batchMap) {
        for (const [id, range] of batchMap.entries()) {
          resolved.set(id, range);
        }
        return resolved;
      }
    }

    if (typeof this.liveCollab.resolveRelativeRange !== 'function') {
      return resolved;
    }
    await Promise.all(
      anchored.map(async (change) => {
        const range = await Promise.resolve(
          this.liveCollab.resolveRelativeRange(
            docSpaceId,
            targetDocId,
            change.anchorStart!,
            change.anchorEnd,
            referenceText,
          ),
        ).catch(() => null);
        if (range) resolved.set(change.id, range);
      }),
    );
    return resolved;
  }

  private async loadDocState(spaceId: string, docId: string) {
    if (this.scopeRepo) {
      const record = await this.scopeRepo.findDocInProject(spaceId, docId);
      if (!record) return null;
      const lines = this.pageService
        ? await this.pageService.getHydratedDocLines(record)
        : extractStringLines(record.lines);
      return {
        targetDocId: record.id,
        docSpaceId: getRecordSpaceId(record) || spaceId,
        lines,
        version: record.version ?? 0,
        rev: record.rev ?? 0,
      };
    }
    const doc = await this.docstoreService.getDoc(spaceId, docId);
    return {
      targetDocId: docId,
      docSpaceId: doc.projectId || spaceId,
      lines: doc.lines || [''],
      version: doc.version ?? 0,
      rev: doc.rev ?? 0,
    };
  }

  private async executeWithOccRetry(
    spaceId: string,
    docId: string,
    changes: readonly TrackChange[],
    decision: ReviewDecision,
    partialMode: boolean,
  ): Promise<DocBatchPatchOutcome | null> {
    if (changes.length === 0) return null;
    await this.liveCollab.flushDocs(spaceId, [docId]).catch(() => []);

    for (let attempt = 0; attempt < MAX_OCC_ATTEMPTS; attempt++) {
      const loaded = await this.loadDocState(spaceId, docId);
      if (!loaded) return null;

      const baseText = loaded.lines.join('\n');
      const yjsRanges = await this.resolveYjsRanges(
        loaded.docSpaceId,
        loaded.targetDocId,
        changes,
        baseText,
      );

      let nextLines: string[];
      let mutated: boolean;
      let appliedIds: string[];
      let skippedIds: string[];

      if (partialMode) {
        const partial = LinePatcher.applyDecisionBatchPartial(
          loaded.lines,
          changes,
          decision,
          yjsRanges,
          loaded.rev,
        );
        nextLines = partial.lines;
        mutated = partial.mutated;
        appliedIds = partial.appliedIds;
        skippedIds = partial.skippedStale.map((s) => s.id);
      } else {
        const strict = LinePatcher.applyDecisionBatch(
          loaded.lines,
          changes,
          decision,
          yjsRanges,
          loaded.rev,
        );
        nextLines = strict.lines;
        mutated = strict.mutated;
        appliedIds = changes.map((c) => c.id);
        skippedIds = [];
      }

      if (!mutated || appliedIds.length === 0) {
        return {
          lines: nextLines,
          version: loaded.version,
          rev: loaded.rev,
          spaceId: loaded.docSpaceId,
          appliedIds,
          skippedIds,
        };
      }

      try {
        const updateRes = await this.docstoreService.updateDoc(
          loaded.docSpaceId,
          loaded.targetDocId,
          {
            lines: nextLines,
            version: loaded.version + 1,
            expectedRev: loaded.rev,
          },
        );
        const finalVersion = updateRes?.doc?.version ?? loaded.version + 1;
        const finalRev =
          updateRes?.rev ?? updateRes?.doc?.rev ?? loaded.rev + 1;
        const persistedLines = updateRes?.doc?.lines ?? nextLines;
        const policy = { mode: 'rebase', baseText } as const;

        if (this.domainEventBus) {
          await this.domainEventBus.publish({
            type: 'manuscript.document.mutated',
            projectId: loaded.docSpaceId,
            docId: loaded.targetDocId,
            lines: persistedLines,
            policy,
            rev: finalRev,
            version: finalVersion,
            source: 'track-changes',
            occurredAt: Date.now(),
          });
        } else {
          await this.liveCollab
            .applyExternalText(
              loaded.docSpaceId,
              loaded.targetDocId,
              persistedLines.join('\n'),
              policy,
            )
            .catch(() => false);
        }

        return {
          lines: persistedLines,
          version: finalVersion,
          rev: finalRev,
          spaceId: loaded.docSpaceId,
          appliedIds,
          skippedIds,
        };
      } catch (err: unknown) {
        if (this.isConflictError(err) && attempt < MAX_OCC_ATTEMPTS - 1) {
          const delayMs = computeOccJitterMs(attempt);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          await this.liveCollab.flushDocs(spaceId, [docId]).catch(() => []);
          continue;
        }
        throw err;
      }
    }

    throw new PatchConflictError(docId);
  }

  public applyChange(
    spaceId: string,
    docId: string,
    change: TrackChange,
  ): Promise<DocPatchOutcome | null> {
    return this.executeWithOccRetry(spaceId, docId, [change], 'accept', false);
  }

  public revertChange(
    spaceId: string,
    docId: string,
    change: TrackChange,
  ): Promise<DocPatchOutcome | null> {
    return this.executeWithOccRetry(spaceId, docId, [change], 'reject', false);
  }

  public applyBatch(
    spaceId: string,
    docId: string,
    changes: TrackChange[],
    isAccept: boolean,
  ): Promise<DocPatchOutcome | null> {
    return this.executeWithOccRetry(
      spaceId,
      docId,
      changes,
      isAccept ? 'accept' : 'reject',
      false,
    );
  }

  public applyBatchPartial(
    spaceId: string,
    docId: string,
    changes: readonly TrackChange[],
    isAccept: boolean,
  ): Promise<DocBatchPatchOutcome | null> {
    return this.executeWithOccRetry(
      spaceId,
      docId,
      changes,
      isAccept ? 'accept' : 'reject',
      true,
    );
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ChangeType } from '@prisma/client';
import { AuthenticatedRequest, isUuid } from '@/core';
import { UserResolverService } from '@/modules/pages/core';
import { ScopeRepository } from '@/modules/pages/docstore';
import { PageService } from '@/modules/pages/page';
import { DocPatcher } from '../adapters/doc-patcher.adapter';
import { TrackChange } from '../domain/change.domain';
import { LinePatcher } from '../domain/patcher.domain';
import { PatchConflictError, StaleAnchorError } from '../domain/review.errors';
import { ReviewMapper, decodeAnchorBase64, encodeAnchorBase64, toSuggestionDto } from '../mappers/review.mapper';
import { validateSuggestionRange } from '../domain/review.policy';
import { TextRange } from '../domain/text-range.domain';
import { REVIEW_EVENTS, emitReviewEvent } from '../review.events';
import { ReviewRepository } from '../review.repository';
import { CreateSuggestionDto } from '../dto/review.dto';
import { resolveReviewTarget } from './review-target.resolver';

export interface ResolvedPageSummary {
  id: string;
  content: string;
  version: number;
  rev: number;
  projectId: string;
}

export interface BatchResolveResult {
  resolvedCount: number;
  skippedIds: string[];
}

@Injectable()
export class SuggestionsService {
  private readonly logger = new Logger(SuggestionsService.name);

  constructor(
    private readonly repo: ReviewRepository,
    private readonly docPatcher: DocPatcher,
    private readonly scopeRepo: ScopeRepository,
    private readonly userResolver: UserResolverService,
    private readonly pageService: PageService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private resolveTarget(
    targetId: string,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    bodySpaceId?: string,
  ) {
    return resolveReviewTarget({
      scopeRepo: this.scopeRepo,
      pageService: this.pageService,
      targetId,
      authSpace,
      routeSpaceId,
      bodySpaceId,
      fallbackPrisma: this.repo.getPrisma?.(),
    });
  }

  private mapPatchError(err: unknown): never {
    if (err instanceof StaleAnchorError || err instanceof PatchConflictError) {
      throw new ConflictException({
        statusCode: 409,
        code: err.code,
        message: err.message,
      });
    }
    throw err;
  }

  public async list(
    targetId: string,
    status?: 'pending' | 'accepted' | 'rejected',
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
  ) {
    if (!isUuid(targetId)) return { suggestions: [] };
    try {
      const { docId, spaceId, crossSpaceMismatch } = await this.resolveTarget(
        targetId,
        routeSpaceId,
        authSpace,
      );
      const docTargetId = docId || targetId;
      if (!spaceId || crossSpaceMismatch) return { suggestions: [] };

      const changes = await this.repo.listChanges(spaceId, docTargetId, status);
      const userMap = await this.userResolver.resolveUserNames(
        changes.map((c) => c.createdById),
      );
      return {
        suggestions: changes.map((c) => toSuggestionDto(c, userMap)),
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to list suggestions for ${targetId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { suggestions: [] };
    }
  }

  public async create(
    targetId: string,
    body: Omit<CreateSuggestionDto, 'type'> & { type?: string },
    req: AuthenticatedRequest,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
  ) {
    const userId = req?.user?.id || req?.user?.sub || null;
    const { docId, spaceId, pageId, crossSpaceMismatch } =
      await this.resolveTarget(targetId, routeSpaceId, authSpace, body?.spaceId);
    if (crossSpaceMismatch) {
      throw new NotFoundException(`Document ${targetId} not found`);
    }
    const docTargetId = docId || targetId;
    if (!spaceId || !isUuid(spaceId) || !isUuid(docTargetId)) {
      throw new BadRequestException(
        'Valid pageId and associated project required to create a suggestion',
      );
    }

    await this.assertDocNotLocked(docTargetId);

    const type: ChangeType =
      body.type === 'delete' ? ChangeType.delete : ChangeType.insert;
    const text = body.suggestedText || body.originalText || '';

    const userMap = await this.userResolver.resolveUserNames([userId]);
    const resolvedUser = userId ? userMap.get(userId) : undefined;
    const authorName =
      resolvedUser?.name ||
      req?.user?.name ||
      req?.user?.email?.split('@')[0] ||
      'Collaborator';
    const authorEmail = req?.user?.email || '';

    const { startLine, endLine, startCol, endCol } =
      validateSuggestionRange(body);
    const saved = await this.repo.saveChange(
      TrackChange.create({
        spaceId,
        pageId: pageId ?? null,
        docId: docTargetId,
        groupId: isUuid(body.groupId) ? body.groupId : null,
        type: type === ChangeType.delete ? 'delete' : 'insert',
        text,
        range: TextRange.create({ startLine, startCol, endLine, endCol }),
        anchorStart: decodeAnchorBase64(body.anchorStart),
        anchorEnd: decodeAnchorBase64(body.anchorEnd),
        baseDocRev: body.baseDocRev ?? null,
        createdById: isUuid(userId) ? userId : null,
      }),
    );

    const anchorStart = encodeAnchorBase64(saved.anchorStart);
    const anchorEnd = encodeAnchorBase64(saved.anchorEnd);
    const suggestion = {
      id: saved.id,
      ...(saved.groupId ? { groupId: saved.groupId } : {}),
      pageId: docTargetId,
      page: docTargetId,
      projectPageId: docTargetId,
      authorId: userId || saved.createdById || 'anonymous',
      author: {
        id: userId || saved.createdById || 'anonymous',
        name: authorName,
        email: authorEmail,
      },
      type: saved.type,
      originalText: saved.type === 'delete' ? saved.text : '',
      suggestedText: saved.type === 'insert' ? saved.text : '',
      text: saved.text,
      fromLine: saved.range.startLine + 1,
      fromColumn: saved.range.startCol,
      toLine: saved.range.endLine + 1,
      toColumn: saved.range.endCol,
      ...(anchorStart ? { anchorStart } : {}),
      ...(anchorEnd ? { anchorEnd } : {}),
      ...(saved.baseDocRev != null ? { baseDocRev: saved.baseDocRev } : {}),
      status: saved.status,
      createdAt: saved.createdAt.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    };

    emitReviewEvent(
      this.eventEmitter,
      spaceId,
      REVIEW_EVENTS.SUGGESTION_CREATED,
      { docId: docTargetId, suggestion },
    );

    return { suggestion };
  }

  public accept(
    targetId: string,
    suggestionId: string,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    userId?: string,
  ) {
    return this.resolveSingle(true, targetId, suggestionId, routeSpaceId, authSpace, userId);
  }

  public reject(
    targetId: string,
    suggestionId: string,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    userId?: string,
  ) {
    return this.resolveSingle(false, targetId, suggestionId, routeSpaceId, authSpace, userId);
  }

  private async assertDocNotLocked(docId: string): Promise<void> {
    const review = await this.repo.findDocReview?.(docId);
    if (review?.status === 'locked') {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'DOCUMENT_LOCKED',
        message: 'Cannot modify suggestions on a locked document',
      });
    }
  }

  private async resolveSingle(
    isAccept: boolean,
    targetId: string,
    suggestionId: string,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    userId?: string,
  ) {
    if (!isUuid(suggestionId)) {
      throw new BadRequestException('A valid UUID is required for suggestionId');
    }

    const { docId, spaceId, crossSpaceMismatch } = await this.resolveTarget(
      targetId,
      routeSpaceId,
      authSpace,
    );
    if (!spaceId || crossSpaceMismatch) {
      throw new NotFoundException(`Suggestion ${suggestionId} not found`);
    }
    if (docId) await this.assertDocNotLocked(docId);

    const existing = await this.repo.findChange(spaceId, suggestionId, docId);
    if (!existing) {
      throw new NotFoundException(`Suggestion ${suggestionId} not found`);
    }

    if (existing.status && existing.status !== 'pending') {
      const userMap = await this.userResolver.resolveUserNames([
        existing.createdById,
        userId,
      ]);
      return {
        ok: true,
        suggestion: { ...existing, ...toSuggestionDto(existing, userMap) },
      };
    }

    const nextStatus = isAccept ? 'accepted' : 'rejected';
    const resolvedById = isUuid(userId) ? userId : null;

    if (existing.groupId) {
      const groupMembers = await this.repo.findPendingChangesByGroup(
        spaceId,
        existing.docId,
        existing.groupId,
      );
      if (groupMembers.length > 1) {
        const claimedIds = await this.repo.claimPendingChanges(
          spaceId,
          groupMembers.map((c) => c.id),
          nextStatus,
          resolvedById,
          existing.docId,
        );
        if (claimedIds.length > 0) {
          const claimedSet = new Set(claimedIds);
          const sorted = LinePatcher.sortChangesBottomUp(
            groupMembers.filter((c) => claimedSet.has(c.id)),
          );
          let updatedGroupPage: ResolvedPageSummary | null = null;
          let groupBroadcastSpace = spaceId;

          try {
            const batchOutcome = await this.docPatcher.applyBatch(
              spaceId,
              existing.docId,
              sorted,
              isAccept,
            );
            if (batchOutcome) {
              groupBroadcastSpace = batchOutcome.spaceId;
              updatedGroupPage = {
                id: existing.docId,
                content: batchOutcome.lines.join('\n'),
                version: batchOutcome.version,
                rev: batchOutcome.rev,
                projectId: batchOutcome.spaceId,
              };
            }
          } catch (err: unknown) {
            this.logger.error(
              `Failed to ${isAccept ? 'apply accepted' : 'revert rejected'} grouped suggestion ${suggestionId}, rolling back claims: ${String(err)}`,
            );
            await this.repo
              .revertClaimedChanges(spaceId, claimedIds, nextStatus)
              .catch(() => undefined);
            this.mapPatchError(err);
          }

          emitReviewEvent(
            this.eventEmitter,
            groupBroadcastSpace,
            REVIEW_EVENTS.SUGGESTION_RESOLVED,
            {
              docId: existing.docId,
              changeIds: sorted.map((c) => c.id),
              groupId: existing.groupId,
              action: nextStatus,
              resolvedById,
            },
          );

          const refreshed =
            (await this.repo.findChange(spaceId, suggestionId)) ?? existing;
          const groupUserMap = await this.userResolver.resolveUserNames([
            refreshed.createdById,
            userId,
          ]);
          return {
            ok: true,
            suggestion: {
              ...refreshed,
              ...toSuggestionDto(refreshed, groupUserMap),
            },
            resolvedIds: claimedIds,
            ...(updatedGroupPage ? { page: updatedGroupPage } : {}),
          };
        }
      }
    }

    const claimed = await this.repo.claimPendingChanges(
      spaceId,
      [suggestionId],
      nextStatus,
      resolvedById,
      docId,
    );
    if (claimed.length === 0) {
      const latest =
        (await this.repo.findChange(spaceId, suggestionId)) ?? existing;
      const userMap = await this.userResolver.resolveUserNames([
        latest.createdById,
        userId,
      ]);
      return {
        ok: true,
        suggestion: { ...latest, ...toSuggestionDto(latest, userMap) },
      };
    }

    const record =
      (await this.repo.findChange(spaceId, suggestionId)) ?? existing;
    const domainChange = ReviewMapper.toDomainChange(record, spaceId);

    let updatedPage: ResolvedPageSummary | null = null;
    let broadcastSpaceId = spaceId;

    try {
      const patchOutcome = isAccept
        ? await this.docPatcher.applyChange(spaceId, record.docId, domainChange)
        : await this.docPatcher.revertChange(spaceId, record.docId, domainChange);
      if (patchOutcome) {
        broadcastSpaceId = patchOutcome.spaceId;
        updatedPage = {
          id: record.docId,
          content: patchOutcome.lines.join('\n'),
          version: patchOutcome.version,
          rev: patchOutcome.rev,
          projectId: patchOutcome.spaceId,
        };
      }
    } catch (err: unknown) {
      this.logger.error(
        `Failed to ${isAccept ? 'apply accepted' : 'revert rejected'} suggestion ${suggestionId}, rolling back claim: ${String(err)}`,
      );
      await this.repo
        .revertClaimedChanges(spaceId, [suggestionId], nextStatus)
        .catch(() => undefined);
      this.mapPatchError(err);
    }

    emitReviewEvent(
      this.eventEmitter,
      broadcastSpaceId,
      REVIEW_EVENTS.SUGGESTION_RESOLVED,
      {
        docId: record.docId,
        change: record,
        action: nextStatus,
        resolvedById,
      },
    );

    const userMap = await this.userResolver.resolveUserNames([
      record.createdById,
      userId,
    ]);
    return {
      ok: true,
      suggestion: { ...record, ...toSuggestionDto(record, userMap) },
      ...(updatedPage ? { page: updatedPage } : {}),
    };
  }

  public async batchResolve(
    targetId: string,
    authSpace: string | { id: string } | null,
    isAccept: boolean,
    suggestionIds?: string[],
    userId?: string | null,
  ): Promise<BatchResolveResult> {
    const { docId, spaceId, crossSpaceMismatch } = await this.resolveTarget(
      targetId,
      undefined,
      authSpace,
    );
    if (!spaceId || crossSpaceMismatch) {
      return { resolvedCount: 0, skippedIds: [] };
    }
    const targetDocId = docId || targetId;
    await this.assertDocNotLocked(targetDocId);

    const pending = await this.repo.listChanges(spaceId, targetDocId, 'pending');
    const requestedSet =
      suggestionIds && suggestionIds.length > 0 ? new Set(suggestionIds) : null;
    const filtered = requestedSet
      ? pending.filter((c) => requestedSet.has(c.id))
      : pending;
    if (filtered.length === 0) {
      return { resolvedCount: 0, skippedIds: [] };
    }

    const resolvedStatus = isAccept ? 'accepted' : 'rejected';
    const resolvedById = isUuid(userId) ? userId : null;
    const claimedIds = await this.repo.claimPendingChanges(
      spaceId,
      filtered.map((c) => c.id),
      resolvedStatus,
      resolvedById,
      targetDocId,
    );
    if (claimedIds.length === 0) {
      return { resolvedCount: 0, skippedIds: [] };
    }

    const claimedSet = new Set(claimedIds);
    const claimedChanges = LinePatcher.sortChangesBottomUp(
      filtered.filter((c) => claimedSet.has(c.id)),
      isAccept ? 'accept' : 'reject',
    );

    let appliedIds: string[] = [];
    let skippedIds: string[] = [];
    try {
      if (typeof this.docPatcher.applyBatchPartial === 'function') {
        const outcome = await this.docPatcher.applyBatchPartial(
          spaceId,
          targetDocId,
          claimedChanges,
          isAccept,
        );
        appliedIds = outcome ? outcome.appliedIds : claimedIds;
        skippedIds = outcome ? outcome.skippedIds : [];
      } else {
        await this.docPatcher.applyBatch(
          spaceId,
          targetDocId,
          claimedChanges,
          isAccept,
        );
        appliedIds = claimedIds;
      }
    } catch (err: unknown) {
      await this.repo
        .revertClaimedChanges(spaceId, claimedIds, resolvedStatus)
        .catch(() => undefined);
      this.mapPatchError(err);
    }

    if (skippedIds.length > 0) {
      await this.repo
        .revertClaimedChanges(spaceId, skippedIds, resolvedStatus)
        .catch(() => undefined);
    }

    if (appliedIds.length > 0) {
      emitReviewEvent(
        this.eventEmitter,
        spaceId,
        REVIEW_EVENTS.SUGGESTION_RESOLVED,
        {
          docId: targetDocId,
          changeIds: appliedIds,
          skippedIds,
          action: resolvedStatus,
          resolvedById,
        },
      );
    }

    return {
      resolvedCount: appliedIds.length,
      skippedIds,
    };
  }
}

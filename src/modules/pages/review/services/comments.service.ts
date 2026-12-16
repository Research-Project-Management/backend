import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthenticatedRequest, isUuid } from '@/core';
import { UserResolverService, getRecordSpaceId } from '@/modules/pages/core';
import { ScopeRepository } from '@/modules/pages/docstore';
import { PageService } from '@/modules/pages/page';
import { RolePolicy, Role } from '@/modules/identity/authz';
import { CommentThread } from '../domain/comment.domain';
import { validateCommentLines } from '../domain/review.policy';
import { TextRange } from '../domain/text-range.domain';
import {
  decodeAnchorBase64,
  encodeAnchorBase64,
  toCommentDto,
} from '../mappers/review.mapper';
import { REVIEW_EVENTS, emitReviewEvent } from '../review.events';
import { ReviewRepository } from '../review.repository';
import {
  type CommentServiceContext,
  addCommentReplyHelper,
  assertCommentAuthorOrPolicy,
  assertDocNotLockedHelper,
  deleteCommentReplyHelper,
  formatReloadedThreadHelper,
  loadUnlockedThreadOrThrow,
  resolveMentionTargets,
  updateCommentReplyHelper,
} from './comment-replies.helper';
import { resolveReviewTarget } from './review-target.resolver';

@Injectable()
export class CommentsService {
  private readonly logger = new Logger(CommentsService.name);

  constructor(
    private readonly repo: ReviewRepository,
    private readonly scopeRepo: ScopeRepository,
    private readonly userResolver: UserResolverService,
    private readonly pageService: PageService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private get context(): CommentServiceContext {
    return {
      repo: this.repo,
      scopeRepo: this.scopeRepo,
      userResolver: this.userResolver,
      pageService: this.pageService,
      eventEmitter: this.eventEmitter,
    };
  }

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

  public async list(
    targetId: string,
    status?: string,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    pagination?: { cursor?: string; limit?: number },
  ) {
    const isPaginated =
      pagination?.limit !== undefined || Boolean(pagination?.cursor);
    const emptyRes = () =>
      isPaginated
        ? { comments: [], nextCursor: null, hasMore: false }
        : { comments: [] };
    if (!isUuid(targetId)) return emptyRes();

    try {
      const { docId, spaceId, crossSpaceMismatch } = await this.resolveTarget(
        targetId,
        routeSpaceId,
        authSpace,
      );
      const docTargetId = docId || targetId;
      if (!spaceId || crossSpaceMismatch) return emptyRes();

      const isResolved =
        status === 'resolved' ? true : status === 'open' ? false : undefined;

      let threads: Awaited<ReturnType<typeof this.repo.listThreads>>;
      let nextCursor: string | null = null;
      let hasMore = false;

      if (isPaginated) {
        const page = await this.repo.listThreadsPaginated(
          spaceId,
          docTargetId,
          {
            isResolved,
            cursor: pagination?.cursor,
            limit: pagination?.limit,
          },
        );
        threads = page.items;
        nextCursor = page.nextCursor;
        hasMore = page.hasMore;
      } else {
        threads = await this.repo.listThreads(spaceId, docTargetId, isResolved);
      }

      const userIds: (string | null | undefined)[] = [];
      for (const t of threads) {
        userIds.push(t.createdById);
        for (const r of t.replies) userIds.push(r.createdById);
      }
      const userMap = await this.userResolver.resolveUserNames(userIds);
      const comments = threads.map((t) =>
        toCommentDto(t, userMap, { includeAvatar: true, includeDocId: false }),
      );
      return isPaginated ? { comments, nextCursor, hasMore } : { comments };
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to list comments for ${targetId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return emptyRes();
    }
  }

  public async create(
    targetId: string,
    body: {
      content: string;
      line?: number;
      lineEnd?: number;
      anchorStart?: string;
      anchorEnd?: string;
      baseDocRev?: number;
      spaceId?: string;
    },
    req: AuthenticatedRequest,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
  ) {
    const { docId, spaceId, pageId, crossSpaceMismatch } =
      await this.resolveTarget(
        targetId,
        routeSpaceId,
        authSpace,
        body?.spaceId,
      );
    if (crossSpaceMismatch)
      throw new NotFoundException(`Document ${targetId} not found`);
    const docTargetId = docId || targetId;
    if (!spaceId || !isUuid(spaceId) || !isUuid(docTargetId)) {
      throw new BadRequestException(
        'Valid pageId and associated project required to create a comment',
      );
    }

    const userId = req?.user?.id || req?.user?.sub || null;
    const [, userMap] = await Promise.all([
      assertDocNotLockedHelper(this.repo, docTargetId),
      this.userResolver.resolveUserNames([userId]),
    ]);
    const resolvedUser = userId ? userMap.get(userId) : undefined;
    const authorName =
      resolvedUser?.name ||
      req?.user?.name ||
      req?.user?.email?.split('@')[0] ||
      'Collaborator';

    const { startLine, endLine } = validateCommentLines(
      body.line,
      body.lineEnd,
    );
    const saved = await this.repo.saveThread(
      CommentThread.create({
        spaceId,
        pageId: pageId ?? null,
        docId: docTargetId,
        quote: body.content,
        range: TextRange.create({ startLine, startCol: 0, endLine, endCol: 0 }),
        anchorStart: decodeAnchorBase64(body.anchorStart),
        anchorEnd: decodeAnchorBase64(body.anchorEnd),
        baseDocRev: body.baseDocRev ?? null,
        createdById: isUuid(userId) ? userId : null,
      }),
    );

    const anchorStart = encodeAnchorBase64(saved.anchorStart);
    const anchorEnd = encodeAnchorBase64(saved.anchorEnd);
    const commentPayload = {
      id: saved.id,
      page: docTargetId,
      projectPageId: docTargetId,
      docId: docTargetId,
      author: {
        id: userId || saved.createdById || 'anonymous',
        name: authorName,
      },
      content: saved.quote || '',
      line: saved.range.startLine,
      lineEnd: saved.range.endLine,
      ...(anchorStart ? { anchorStart } : {}),
      ...(anchorEnd ? { anchorEnd } : {}),
      ...(saved.baseDocRev != null ? { baseDocRev: saved.baseDocRev } : {}),
      status: 'open',
      replies: [],
      createdAt: saved.createdAt.toISOString(),
      updatedAt: saved.updatedAt.toISOString(),
    };

    const mentionedUserIds = resolveMentionTargets(body.content, userId);
    emitReviewEvent(this.eventEmitter, spaceId, REVIEW_EVENTS.COMMENT_CREATED, {
      docId: docTargetId,
      comment: commentPayload,
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
    });

    return { comment: commentPayload };
  }

  public async update(
    targetId: string,
    commentId: string,
    body: {
      content?: string;
      status?: 'open' | 'resolved';
      resolved?: boolean;
    },
    req: AuthenticatedRequest,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    role?: Role,
  ) {
    const { spaceId: targetSpaceId, thread } = await loadUnlockedThreadOrThrow(
      this.context,
      targetId,
      commentId,
      routeSpaceId,
      authSpace,
    );

    const hasResolutionChange =
      body.resolved !== undefined || body.status !== undefined;
    if (
      hasResolutionChange &&
      !RolePolicy.satisfiesMinRole(role ?? Role.REVIEWER, Role.CONTRIBUTOR)
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ROLE_INSUFFICIENT',
        message: 'Only contributors or higher can resolve or reopen comments',
      });
    }

    if (body.content !== undefined) {
      assertCommentAuthorOrPolicy(
        req,
        role,
        commentId,
        thread.createdById,
        'update',
        'Only the comment author or a coordinator/owner can edit this comment',
      );
    }

    const userId = req?.user?.id || req?.user?.sub;
    const isResolved =
      body.resolved !== undefined
        ? Boolean(body.resolved)
        : body.status !== undefined
          ? body.status === 'resolved'
          : thread.isResolved;
    const quote = body.content !== undefined ? body.content : thread.quote;
    const spaceId =
      thread.doc?.spaceId || getRecordSpaceId(thread) || targetSpaceId;

    await this.repo.updateThread(spaceId, commentId, {
      quote,
      isResolved,
      ...(hasResolutionChange
        ? {
            resolvedAt: isResolved ? new Date() : null,
            resolvedById: isResolved && isUuid(userId) ? userId : null,
          }
        : {}),
    });
    const { thread: updated, commentPayload } =
      await formatReloadedThreadHelper(this.context, spaceId, commentId, {
        throwIfMissing: true,
      });

    const mentionedUserIds =
      body.content !== undefined
        ? resolveMentionTargets(body.content, userId, thread.quote)
        : [];

    emitReviewEvent(
      this.eventEmitter,
      updated?.doc?.spaceId || getRecordSpaceId(updated) || spaceId,
      REVIEW_EVENTS.COMMENT_UPDATED,
      {
        docId: updated!.docId,
        comment: commentPayload,
        ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
      },
    );

    return { comment: commentPayload };
  }

  public async remove(
    targetId: string,
    commentId: string,
    req: AuthenticatedRequest,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    role?: Role,
  ) {
    const { spaceId: targetSpaceId, thread: existing } =
      await loadUnlockedThreadOrThrow(
        this.context,
        targetId,
        commentId,
        routeSpaceId,
        authSpace,
      );

    assertCommentAuthorOrPolicy(
      req,
      role,
      commentId,
      existing.createdById,
      'delete',
      'Only the comment author or a coordinator/owner can delete this comment',
    );

    const userId = req?.user?.id || req?.user?.sub;
    const spaceId =
      existing.doc?.spaceId || getRecordSpaceId(existing) || targetSpaceId;
    await this.repo.deleteThread(spaceId, commentId, userId);
    emitReviewEvent(this.eventEmitter, spaceId, REVIEW_EVENTS.COMMENT_DELETED, {
      docId: existing.docId,
      commentId,
    });
    return { success: true };
  }

  public async resolve(
    targetId: string,
    commentId: string,
    body: { resolved?: boolean },
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
    currentUserId?: string,
  ) {
    const isResolved = body.resolved ?? true;
    const { spaceId } = await loadUnlockedThreadOrThrow(
      this.context,
      targetId,
      commentId,
      routeSpaceId,
      authSpace,
    );

    await this.repo.updateThread(spaceId, commentId, {
      isResolved,
      resolvedAt: isResolved ? new Date() : null,
      resolvedById: isResolved && isUuid(currentUserId) ? currentUserId : null,
    });
    const { thread: updated, commentPayload } =
      await formatReloadedThreadHelper(this.context, spaceId, commentId, {
        extraUserIds: [currentUserId],
        throwIfMissing: true,
      });

    emitReviewEvent(
      this.eventEmitter,
      updated?.doc?.spaceId || getRecordSpaceId(updated) || spaceId,
      REVIEW_EVENTS.COMMENT_RESOLVED,
      {
        docId: updated!.docId,
        commentId: updated!.id,
        resolved: isResolved,
        comment: commentPayload,
      },
    );

    return { comment: commentPayload };
  }

  public addReply(
    targetId: string,
    commentId: string,
    body: { content: string },
    req: AuthenticatedRequest,
    routeSpaceId?: string,
    authSpace?: string | { id: string } | null,
  ) {
    return addCommentReplyHelper(
      this.context,
      targetId,
      commentId,
      body,
      req,
      routeSpaceId,
      authSpace,
    );
  }

  public updateReply(
    targetId: string,
    commentId: string,
    replyId: string,
    body: { content: string },
    routeSpaceId?: string,
    req?: AuthenticatedRequest,
    authSpace?: string | { id: string } | null,
    role?: Role,
  ) {
    return updateCommentReplyHelper(
      this.context,
      targetId,
      commentId,
      replyId,
      body,
      routeSpaceId,
      req,
      authSpace,
      role,
    );
  }

  public deleteReply(
    targetId: string,
    commentId: string,
    replyId: string,
    routeSpaceId?: string,
    req?: AuthenticatedRequest,
    authSpace?: string | { id: string } | null,
    role?: Role,
  ) {
    return deleteCommentReplyHelper(
      this.context,
      targetId,
      commentId,
      replyId,
      routeSpaceId,
      req,
      authSpace,
      role,
    );
  }
}

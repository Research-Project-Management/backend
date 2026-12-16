import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthenticatedRequest, isUuid } from '@/core';
import { UserResolverService, getRecordSpaceId } from '@/modules/pages/core';
import { ScopeRepository } from '@/modules/pages/docstore';
import { PageService } from '@/modules/pages/page';
import {
  Permission,
  PermissionBitmaskUtil,
  Role,
} from '@/modules/identity/authz';
import { CommentReply } from '../domain/comment.domain';
import { assertCanModifyItem } from '../domain/review.policy';
import { extractMentionUserIds, toCommentDto } from '../mappers/review.mapper';
import { REVIEW_EVENTS, emitReviewEvent } from '../review.events';
import { ReviewRepository } from '../review.repository';
import { resolveReviewTarget } from './review-target.resolver';

export interface CommentServiceContext {
  readonly repo: ReviewRepository;
  readonly scopeRepo: ScopeRepository;
  readonly userResolver: UserResolverService;
  readonly pageService: PageService;
  readonly eventEmitter?: EventEmitter2;
}

export function resolveMentionTargets(
  content: string,
  authorId?: string | null,
  previousContent?: string | null,
): string[] {
  const normalizedAuthor = authorId ? authorId.toLowerCase() : null;
  const prevSet = previousContent
    ? new Set(extractMentionUserIds(previousContent))
    : null;
  return extractMentionUserIds(content).filter(
    (id) => id !== normalizedAuthor && (!prevSet || !prevSet.has(id)),
  );
}

export async function assertDocNotLockedHelper(
  repo: ReviewRepository,
  docId: string,
): Promise<void> {
  const review = await repo.findDocReview?.(docId);
  if (review?.status === 'locked') {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'DOCUMENT_LOCKED',
      message: 'Cannot modify comments on a locked document',
    });
  }
}

function assertCommentMutationAllowed(
  userId: string,
  role: Role,
  permissionBitmask: string | undefined,
  authorId: string,
  action: 'update' | 'delete',
): void {
  const isAuthor = userId === authorId;
  if (action === 'update') {
    if (!isAuthor) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'FORBIDDEN_COMMENT_UPDATE',
        message:
          'Academic integrity violation: Only the original author can edit their own comment or review.',
      });
    }
    return;
  }

  if (isAuthor || role === Role.OWNER) {
    return;
  }
  if (permissionBitmask) {
    const mask = PermissionBitmaskUtil.fromHex(permissionBitmask);
    if (PermissionBitmaskUtil.has(mask, Permission.COMMENT_DELETE_ANY)) {
      return;
    }
  }
  throw new ForbiddenException({
    statusCode: 403,
    code: 'FORBIDDEN_COMMENT_DELETE',
    message:
      'Insufficient authority: You can only delete your own comments unless you possess moderation privileges.',
  });
}

export function assertCommentAuthorOrPolicy(
  req: AuthenticatedRequest | undefined,
  role: Role | undefined,
  _itemId: string,
  authorId: string | null | undefined,
  action: 'update' | 'delete',
  fallbackMessage: string,
): void {
  const userId = req?.user?.id || req?.user?.sub;
  const reqCtx = req as
    { projectMember?: { permissionBitmask?: string } } | undefined;
  if (authorId && !(action === 'delete' && role === Role.COORDINATOR)) {
    assertCommentMutationAllowed(
      userId ?? '',
      role ?? Role.REVIEWER,
      reqCtx?.projectMember?.permissionBitmask,
      authorId,
      action,
    );
    return;
  }
  assertCanModifyItem(authorId, userId, role, fallbackMessage);
}

export async function loadUnlockedThreadOrThrow(
  ctx: CommentServiceContext,
  targetId: string,
  commentId: string,
  routeSpaceId?: string,
  authSpace?: string | { id: string } | null,
  notFoundMessage = `Comment thread ${commentId} not found`,
) {
  if (!isUuid(commentId)) {
    throw new BadRequestException('A valid UUID is required for commentId');
  }
  const { docId, spaceId, crossSpaceMismatch } = await resolveReviewTarget({
    scopeRepo: ctx.scopeRepo,
    pageService: ctx.pageService,
    targetId,
    authSpace,
    routeSpaceId,
    fallbackPrisma: ctx.repo.getPrisma?.(),
  });
  if (!spaceId || crossSpaceMismatch)
    throw new NotFoundException(notFoundMessage);

  const [thread, preloadedReview] = await Promise.all([
    ctx.repo.findThread(spaceId, commentId, docId),
    docId && ctx.repo.findDocReview
      ? Promise.resolve(ctx.repo.findDocReview(docId))
      : Promise.resolve(null),
  ]);
  if (!thread) throw new NotFoundException(notFoundMessage);

  const review =
    docId && thread.docId === docId
      ? preloadedReview
      : await ctx.repo.findDocReview?.(thread.docId);
  if (review?.status === 'locked') {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'DOCUMENT_LOCKED',
      message: 'Cannot modify comments on a locked document',
    });
  }

  return { spaceId, thread };
}

export async function formatReloadedThreadHelper(
  ctx: CommentServiceContext,
  spaceId: string,
  commentId: string,
  options?: {
    extraUserIds?: (string | null | undefined)[];
    includeAvatar?: boolean;
    includeDocId?: boolean;
    throwIfMissing?: boolean;
  },
) {
  const thread = await ctx.repo.findThread(spaceId, commentId);
  if (!thread) {
    if (options?.throwIfMissing) {
      throw new NotFoundException(`Comment thread ${commentId} not found`);
    }
    return { thread: null, commentPayload: null };
  }
  const userMap = await ctx.userResolver.resolveUserNames([
    thread.createdById,
    ...(options?.extraUserIds ?? []),
    ...(thread.replies || []).map((r) => r.createdById),
  ]);
  return {
    thread,
    commentPayload: toCommentDto(thread, userMap, {
      includeAvatar: options?.includeAvatar,
      includeDocId: options?.includeDocId,
    }),
  };
}

export async function addCommentReplyHelper(
  ctx: CommentServiceContext,
  targetId: string,
  commentId: string,
  body: { content: string },
  req: AuthenticatedRequest,
  routeSpaceId?: string,
  authSpace?: string | { id: string } | null,
) {
  const userId = req?.user?.id || req?.user?.sub || null;
  const { spaceId, thread } = await loadUnlockedThreadOrThrow(
    ctx,
    targetId,
    commentId,
    routeSpaceId,
    authSpace,
  );
  if (thread.isResolved) {
    throw new BadRequestException(
      'Cannot add reply to a resolved comment thread',
    );
  }

  const reply = CommentReply.create({
    threadId: commentId,
    content: body.content,
    createdById: isUuid(userId) ? userId : null,
  });
  await ctx.repo.addReply(commentId, reply);
  const mentionedUserIds = resolveMentionTargets(body.content, userId);

  const { thread: updated, commentPayload } = await formatReloadedThreadHelper(
    ctx,
    spaceId,
    commentId,
    { throwIfMissing: true },
  );

  emitReviewEvent(
    ctx.eventEmitter,
    updated?.doc?.spaceId || getRecordSpaceId(updated) || spaceId,
    REVIEW_EVENTS.REPLY_ADDED,
    {
      docId: updated!.docId,
      commentId: updated!.id,
      comment: commentPayload,
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
    },
  );

  return { comment: commentPayload };
}

export async function updateCommentReplyHelper(
  ctx: CommentServiceContext,
  targetId: string,
  commentId: string,
  replyId: string,
  body: { content: string },
  routeSpaceId?: string,
  req?: AuthenticatedRequest,
  authSpace?: string | { id: string } | null,
  role?: Role,
) {
  if (!isUuid(replyId) || !isUuid(commentId)) {
    throw new BadRequestException(
      'Valid UUIDs are required for commentId and replyId',
    );
  }
  const trimmed = typeof body?.content === 'string' ? body.content.trim() : '';
  if (!trimmed || trimmed.length > 10000) {
    throw new BadRequestException(
      'Reply content must be between 1 and 10000 characters',
    );
  }

  const { spaceId, thread } = await loadUnlockedThreadOrThrow(
    ctx,
    targetId,
    commentId,
    routeSpaceId,
    authSpace,
    `Reply ${replyId} not found`,
  );
  const reply = thread.replies?.find((r) => r.id === replyId);
  if (!reply) throw new NotFoundException(`Reply ${replyId} not found`);
  if (thread.isResolved) {
    throw new ConflictException({
      statusCode: 409,
      code: 'COMMENT_THREAD_RESOLVED',
      message: 'Cannot edit reply in a resolved comment thread',
    });
  }

  const userId = req?.user?.id || req?.user?.sub;
  if (reply.createdById) {
    const reqCtx = req as
      { projectMember?: { permissionBitmask?: string } } | undefined;
    assertCommentMutationAllowed(
      userId ?? '',
      role ?? Role.REVIEWER,
      reqCtx?.projectMember?.permissionBitmask,
      reply.createdById,
      'update',
    );
  }

  await ctx.repo.updateReply(thread.id, replyId, trimmed, userId);
  const mentionedUserIds = resolveMentionTargets(
    trimmed,
    userId,
    reply.content,
  );
  const { commentPayload } = await formatReloadedThreadHelper(
    ctx,
    spaceId,
    commentId,
    {
      includeAvatar: true,
      includeDocId: false,
    },
  );

  emitReviewEvent(ctx.eventEmitter, spaceId, REVIEW_EVENTS.REPLY_UPDATED, {
    docId: thread.docId,
    commentId: thread.id,
    replyId,
    comment: commentPayload,
    ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
  });

  return { comment: commentPayload };
}

export async function deleteCommentReplyHelper(
  ctx: CommentServiceContext,
  targetId: string,
  commentId: string,
  replyId: string,
  routeSpaceId?: string,
  req?: AuthenticatedRequest,
  authSpace?: string | { id: string } | null,
  role?: Role,
) {
  if (!isUuid(replyId) || !isUuid(commentId)) {
    throw new BadRequestException(
      'Valid UUIDs are required for commentId and replyId',
    );
  }

  const { spaceId, thread } = await loadUnlockedThreadOrThrow(
    ctx,
    targetId,
    commentId,
    routeSpaceId,
    authSpace,
    `Reply ${replyId} not found`,
  );
  const reply = thread.replies?.find((r) => r.id === replyId);
  if (!reply) throw new NotFoundException(`Reply ${replyId} not found`);

  const userId = req?.user?.id || req?.user?.sub;
  if (userId || role) {
    assertCommentAuthorOrPolicy(
      req,
      role,
      replyId,
      reply.createdById,
      'delete',
      'Only the reply author or a coordinator/owner can delete this reply',
    );
  }

  await ctx.repo.deleteReply(thread.id, replyId, userId).catch(() => false);
  emitReviewEvent(ctx.eventEmitter, spaceId, REVIEW_EVENTS.REPLY_DELETED, {
    docId: thread.docId,
    commentId: thread.id,
    replyId,
  });

  const { commentPayload } = await formatReloadedThreadHelper(
    ctx,
    spaceId,
    commentId,
    {
      includeAvatar: true,
      includeDocId: false,
    },
  );
  return { success: true, comment: commentPayload };
}

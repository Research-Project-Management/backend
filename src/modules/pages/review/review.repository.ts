import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '@/core';
import { ChangeStatus, TrackChange } from './domain/change.domain';
import { CommentReply, CommentThread } from './domain/comment.domain';
import {
  ReviewMapper,
  extractMentionUserIds,
  toPrismaBytes,
  type ChangeWithDoc,
  type DocReviewWithRound,
  type ThreadWithReplies,
} from './mappers/review.mapper';
import {
  type DocReviewMutationPayload,
  createOrUpsertDocReviewHelper,
  findDocReviewHelper,
  getOverviewDataHelper,
  updateDocReviewCasHelper,
} from './repositories/doc-review.helper';

const MAX_LIST_CHANGES_TAKE = 5_000;

@Injectable()
export class ReviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  public getPrisma(): PrismaService {
    return this.prisma;
  }

  private async syncMentions(replyId: string, content: string): Promise<void> {
    if (!this.prisma.commentMention?.createMany) return;
    const userIds = extractMentionUserIds(content);
    if (this.prisma.commentMention.deleteMany) {
      await this.prisma.commentMention.deleteMany({ where: { replyId } });
    }
    if (userIds.length > 0) {
      await this.prisma.commentMention.createMany({
        data: userIds.map((userId) => ({ replyId, userId })),
        skipDuplicates: true,
      });
    }
  }

  // ── Document Changes (Suggestions / Track Changes) ─────────────────────────

  public async saveChange(change: TrackChange): Promise<TrackChange> {
    const { range } = change;
    const record = await this.prisma.docChange.upsert({
      where: { id: change.id },
      create: {
        id: change.id,
        docId: change.docId,
        groupId: change.groupId,
        type: change.type,
        status: change.status,
        text: change.text,
        startLine: range.startLine,
        startCol: range.startCol,
        endLine: range.endLine,
        endCol: range.endCol,
        anchorStart: toPrismaBytes(change.anchorStart),
        anchorEnd: toPrismaBytes(change.anchorEnd),
        baseDocRev: change.baseDocRev,
        createdById: change.createdById,
        resolvedById: change.resolvedById,
        resolvedAt: change.resolvedAt,
        createdAt: change.createdAt,
        updatedAt: change.updatedAt,
      },
      update: {
        status: change.status,
        resolvedById: change.resolvedById,
        resolvedAt: change.resolvedAt,
        updatedAt: change.updatedAt,
      },
      include: { doc: { select: { spaceId: true, pageId: true } } },
    });
    return ReviewMapper.toDomainChange(record, change.spaceId, change.pageId);
  }

  public async findChange(
    spaceId: string,
    changeId: string,
    docId?: string,
  ): Promise<ChangeWithDoc | null> {
    if (!isUUID(changeId)) return null;
    return this.prisma.docChange.findFirst({
      where: {
        id: changeId,
        doc: { spaceId },
        ...(docId && isUUID(docId) ? { docId } : {}),
      },
      include: { doc: { select: { spaceId: true, pageId: true } } },
    });
  }

  public async listChanges(
    spaceId: string,
    docId: string,
    status?: ChangeStatus,
    limit: number = MAX_LIST_CHANGES_TAKE,
  ): Promise<TrackChange[]> {
    const where: Prisma.DocChangeWhereInput = { docId, doc: { spaceId } };
    if (status) where.status = status;
    const clampedTake = Math.min(Math.max(1, limit), MAX_LIST_CHANGES_TAKE);

    const records = await this.prisma.docChange.findMany({
      where,
      include: { doc: { select: { spaceId: true, pageId: true } } },
      orderBy: { createdAt: 'asc' },
      take: clampedTake,
    });
    return records.map((r) => ReviewMapper.toDomainChange(r, spaceId));
  }

  public async findPendingChangesByGroup(
    spaceId: string,
    docId: string,
    groupId: string,
  ): Promise<TrackChange[]> {
    if (!isUUID(groupId) || !this.prisma.docChange?.findMany) return [];
    const records = await Promise.resolve(
      this.prisma.docChange.findMany({
        where: {
          docId,
          groupId,
          status: 'pending',
          doc: { spaceId },
        },
        include: { doc: { select: { spaceId: true, pageId: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ).catch(() => []);
    return Array.isArray(records)
      ? records.map((r) => ReviewMapper.toDomainChange(r, spaceId))
      : [];
  }

  /**
   * Atomically claims all still-pending changes in a SINGLE set-based SQL `UPDATE`
   * (`WHERE id IN (...) AND status = 'pending'`), cutting 160+ sequential DB round-trips
   * down to 1 query (or 2 on partial race) and preventing `P2028` interactive tx timeouts.
   */
  public async claimPendingChanges(
    spaceId: string,
    changeIds: string[],
    nextStatus: 'accepted' | 'rejected',
    resolvedById: string | null,
    docId?: string,
  ): Promise<string[]> {
    const uniqueIds = Array.from(new Set(changeIds.filter((id) => isUUID(id))));
    if (uniqueIds.length === 0) return [];
    const resolvedAt = new Date();
    const scopedDocFilter = docId && isUUID(docId) ? { docId } : {};

    const runClaim = async (
      db: Pick<PrismaService, 'docChange'>,
    ): Promise<string[]> => {
      const res = await db.docChange.updateMany({
        where: {
          id: { in: uniqueIds },
          status: 'pending',
          doc: { spaceId },
          ...scopedDocFilter,
        },
        data: {
          status: nextStatus,
          resolvedAt,
          resolvedById,
          version: { increment: 1 },
          updatedAt: resolvedAt,
        },
      });
      if (res.count <= 0) return [];
      if (res.count === uniqueIds.length) return uniqueIds;

      if (typeof db.docChange.findMany === 'function') {
        const rows = await db.docChange.findMany({
          where: {
            id: { in: uniqueIds },
            status: nextStatus,
            resolvedAt,
            doc: { spaceId },
            ...scopedDocFilter,
          },
          select: { id: true },
        });
        return rows.map((r) => r.id);
      }
      return uniqueIds.slice(0, res.count);
    };

    if (typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction(async (tx) => {
        const client = tx?.docChange ? tx : this.prisma;
        return runClaim(client);
      });
    }
    return runClaim(this.prisma);
  }

  public async revertClaimedChanges(
    spaceId: string,
    changeIds: string[],
    expectedStatus: 'accepted' | 'rejected',
  ): Promise<void> {
    if (changeIds.length === 0) return;
    await this.prisma.docChange.updateMany({
      where: {
        id: { in: changeIds },
        status: expectedStatus,
        doc: { spaceId },
      },
      data: {
        status: 'pending',
        resolvedAt: null,
        resolvedById: null,
        updatedAt: new Date(),
      },
    });
  }

  // ── Comments, Replies & Mentions ───────────────────────────────────────────

  public async saveThread(thread: CommentThread): Promise<CommentThread> {
    const { range } = thread;
    const record = await this.prisma.docComment.upsert({
      where: { id: thread.id },
      create: {
        id: thread.id,
        docId: thread.docId,
        quote: thread.quote,
        startLine: range.startLine,
        startCol: range.startCol,
        endLine: range.endLine,
        endCol: range.endCol,
        anchorStart: toPrismaBytes(thread.anchorStart),
        anchorEnd: toPrismaBytes(thread.anchorEnd),
        baseDocRev: thread.baseDocRev,
        isResolved: thread.isResolved,
        createdById: thread.createdById,
        resolvedById: thread.resolvedById,
        resolvedAt: thread.resolvedAt,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        replies:
          thread.replies.length > 0
            ? {
                create: thread.replies.map((r) => ({
                  id: r.id,
                  content: r.content,
                  createdById: r.createdById,
                  createdAt: r.createdAt,
                  updatedAt: r.updatedAt,
                })),
              }
            : undefined,
      },
      update: {
        isResolved: thread.isResolved,
        resolvedById: thread.resolvedById,
        resolvedAt: thread.resolvedAt,
        updatedAt: thread.updatedAt,
      },
      include: {
        doc: { select: { spaceId: true, pageId: true } },
        replies: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    await Promise.all(
      thread.replies.map((r) => this.syncMentions(r.id, r.content).catch(() => undefined)),
    );
    return ReviewMapper.toDomainThread(record, thread.spaceId, thread.pageId);
  }

  public async findThread(
    spaceId: string,
    threadId: string,
    docId?: string,
  ): Promise<ThreadWithReplies | null> {
    if (!isUUID(threadId)) return null;
    return this.prisma.docComment.findFirst({
      where: {
        id: threadId,
        deletedAt: null,
        doc: { spaceId },
        ...(docId && isUUID(docId) ? { docId } : {}),
      },
      include: {
        doc: { select: { spaceId: true, pageId: true } },
        replies: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  public async listThreads(
    spaceId: string,
    docId: string,
    isResolved?: boolean,
  ): Promise<CommentThread[]> {
    const where: Prisma.DocCommentWhereInput = {
      docId,
      deletedAt: null,
      doc: { spaceId },
    };
    if (isResolved !== undefined) where.isResolved = isResolved;

    const records = await this.prisma.docComment.findMany({
      where,
      include: {
        doc: { select: { spaceId: true, pageId: true } },
        replies: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: MAX_LIST_CHANGES_TAKE,
    });
    return records.map((r) => ReviewMapper.toDomainThread(r, spaceId));
  }

  public async listThreadsPaginated(
    spaceId: string,
    docId: string,
    options: {
      isResolved?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<{
    items: CommentThread[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    const clampedLimit = Math.min(Math.max(1, options.limit ?? 20), 100);
    const where: Prisma.DocCommentWhereInput = {
      docId,
      deletedAt: null,
      doc: { spaceId },
    };
    if (options.isResolved !== undefined) {
      where.isResolved = options.isResolved;
    }

    const validCursor =
      options.cursor && isUUID(options.cursor) ? options.cursor : undefined;

    const records = await this.prisma.docComment.findMany({
      where,
      include: {
        doc: { select: { spaceId: true, pageId: true } },
        replies: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(validCursor ? { cursor: { id: validCursor }, skip: 1 } : {}),
      take: clampedLimit + 1,
    });

    const hasMore = records.length > clampedLimit;
    const pageRecords = hasMore ? records.slice(0, clampedLimit) : records;
    const nextCursor =
      hasMore && pageRecords.length > 0
        ? pageRecords[pageRecords.length - 1].id
        : null;

    return {
      items: pageRecords.map((r) => ReviewMapper.toDomainThread(r, spaceId)),
      nextCursor,
      hasMore,
    };
  }

  public async updateThread(
    spaceId: string,
    commentId: string,
    data: Prisma.DocCommentUpdateManyMutationInput,
  ): Promise<boolean> {
    const res = await this.prisma.docComment.updateMany({
      where: { id: commentId, deletedAt: null, doc: { spaceId } },
      data: { ...data, version: { increment: 1 } },
    });
    return res.count > 0;
  }

  public async deleteThread(
    spaceId: string,
    commentId: string,
    deletedById?: string | null,
  ): Promise<boolean> {
    const res = await this.prisma.docComment.updateMany({
      where: { id: commentId, deletedAt: null, doc: { spaceId } },
      data: {
        deletedAt: new Date(),
        ...(deletedById && isUUID(deletedById) ? { deletedById } : {}),
      },
    });
    if (res.count > 0 && this.prisma.commentMention?.deleteMany) {
      await this.prisma.commentMention
        .deleteMany({ where: { reply: { commentId } } })
        .catch(() => undefined);
    }
    return res.count > 0;
  }

  public async addReply(
    commentId: string,
    reply: CommentReply,
  ): Promise<CommentReply> {
    const record = await this.prisma.commentReply.create({
      data: {
        id: reply.id,
        commentId,
        content: reply.content,
        createdById: reply.createdById,
        createdAt: reply.createdAt,
        updatedAt: reply.updatedAt,
      },
    });
    await this.syncMentions(record.id, reply.content).catch(() => undefined);
    return ReviewMapper.toDomainReply(record);
  }

  public async updateReply(
    commentId: string,
    replyId: string,
    content: string,
    updatedById?: string | null,
  ): Promise<boolean> {
    if (!isUUID(commentId) || !isUUID(replyId)) return false;
    const trimmed = content.trim();
    const res = await this.prisma.commentReply.updateMany({
      where: { id: replyId, commentId, deletedAt: null },
      data: {
        content: trimmed,
        ...(updatedById && isUUID(updatedById) ? { updatedById } : {}),
        version: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    if (res.count > 0) {
      await this.syncMentions(replyId, trimmed).catch(() => undefined);
      return true;
    }
    return false;
  }

  public async deleteReply(
    commentId: string,
    replyId: string,
    deletedById?: string | null,
  ): Promise<boolean> {
    if (!isUUID(commentId) || !isUUID(replyId)) return false;
    const res = await this.prisma.commentReply.updateMany({
      where: { id: replyId, commentId, deletedAt: null },
      data: {
        deletedAt: new Date(),
        ...(deletedById && isUUID(deletedById) ? { deletedById } : {}),
      },
    });
    if (res.count > 0 && this.prisma.commentMention?.deleteMany) {
      await this.prisma.commentMention
        .deleteMany({ where: { replyId } })
        .catch(() => undefined);
    }
    return res.count > 0;
  }

  // ── Overview, DocReview & ReviewRound ──────────────────────────────────────

  public getOverviewData(spaceId: string, explicitPageId?: string) {
    return getOverviewDataHelper(this.prisma, spaceId, explicitPageId);
  }

  public findDocReview(docId: string): Promise<DocReviewWithRound | null> {
    return findDocReviewHelper(this.prisma, docId);
  }

  public updateDocReviewCas(
    docId: string,
    spaceId: string,
    expectedVersion: number,
    data: DocReviewMutationPayload,
  ): Promise<boolean> {
    return updateDocReviewCasHelper(
      this.prisma,
      docId,
      spaceId,
      expectedVersion,
      data,
    );
  }

  public createOrUpsertDocReview(
    docId: string,
    _spaceId: string,
    data: DocReviewMutationPayload,
  ): Promise<void> {
    return createOrUpsertDocReviewHelper(this.prisma, docId, data);
  }
}

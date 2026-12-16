import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/core';
import { Prisma } from '@prisma/client';
import {
  USER_MINIMAL_SELECT,
  mapUserMinimal,
  UserProfileSource,
  resolveWorkItemUuid as resolveSharedWorkItemUuid,
} from '@/modules/project/work-item/common/types/shared.types';

function mapCommentAuthor<
  T extends { createdBy?: UserProfileSource | null; createdById: string },
>(comment: T | null) {
  if (!comment) return null;
  const { createdBy, ...rest } = comment;
  return {
    ...rest,
    authorId: comment.createdById,
    author: createdBy ? mapUserMinimal(createdBy) : null,
  };
}

@Injectable()
export class CommentRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async resolveWorkItemUuid(
    workItemIdOrIdentifier: string,
  ): Promise<string | null> {
    return resolveSharedWorkItemUuid(
      this.prismaService,
      workItemIdOrIdentifier,
    );
  }

  async findAuthorById(userId: string) {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: USER_MINIMAL_SELECT,
    });
    return mapUserMinimal(user);
  }

  async findWorkItemComments(
    workItemId: string,
    pagination?: { cursor?: string; limit?: number },
  ) {
    const itemUuid = await this.resolveWorkItemUuid(workItemId);
    if (!itemUuid) return [];
    const take = Math.min(Math.max(pagination?.limit ?? 100, 1), 200);
    const comments = await this.prismaService.workItemComment.findMany({
      where: { workItemId: itemUuid },
      orderBy: { createdAt: 'asc' },
      take,
      ...(pagination?.cursor
        ? { cursor: { id: pagination.cursor }, skip: 1 }
        : {}),
      include: {
        createdBy: { select: USER_MINIMAL_SELECT },
      },
    });
    return comments.map((c) => mapCommentAuthor(c));
  }

  async findCommentById(commentId: string) {
    const comment = await this.prismaService.workItemComment.findUnique({
      where: { id: commentId },
      include: {
        createdBy: { select: USER_MINIMAL_SELECT },
      },
    });
    return mapCommentAuthor(comment);
  }

  async findCommentWithProject(commentId: string) {
    const comment = await this.prismaService.workItemComment.findUnique({
      where: { id: commentId },
      include: {
        workItem: {
          select: {
            spaceId: true,
            space: {
              select: {
                project: { select: { id: true, createdById: true } },
              },
            },
          },
        },
      },
    });
    if (!comment) return null;
    return {
      ...comment,
      authorId: comment.createdById,
    };
  }

  async createComment(data: {
    workItemId: string;
    authorId: string;
    content: string;
    attachments?: Prisma.InputJsonValue;
  }) {
    const itemUuid = await this.resolveWorkItemUuid(data.workItemId);
    if (!itemUuid) {
      throw new NotFoundException(`Work item "${data.workItemId}" not found`);
    }
    const comment = await this.prismaService.workItemComment.create({
      data: {
        workItemId: itemUuid,
        createdById: data.authorId,
        content: data.content,
        attachments: data.attachments ?? [],
      },
      include: {
        createdBy: { select: USER_MINIMAL_SELECT },
        workItem: { select: { spaceId: true } },
      },
    });
    return mapCommentAuthor(comment)!;
  }

  async updateComment(
    commentId: string,
    data: {
      content?: string;
      isEdited?: boolean;
      reactions?: Prisma.InputJsonValue;
      replies?: Prisma.InputJsonValue;
      attachments?: Prisma.InputJsonValue;
    },
  ) {
    const comment = await this.prismaService.workItemComment.update({
      where: { id: commentId },
      data,
      include: {
        createdBy: { select: USER_MINIMAL_SELECT },
      },
    });
    return mapCommentAuthor(comment)!;
  }

  async toggleReactionTx(commentId: string, userId: string, emoji: string) {
    return this.prismaService.$transaction(async (tx) => {
      const existing = await tx.workItemComment.findUnique({
        where: { id: commentId },
        include: {
          createdBy: { select: USER_MINIMAL_SELECT },
        },
      });
      if (!existing) return null;

      const raw = existing.reactions;
      const reactions: Record<string, string[]> =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? { ...(raw as Record<string, string[]>) }
          : {};
      const currentUsers =
        Object.prototype.hasOwnProperty.call(reactions, emoji) &&
        Array.isArray(reactions[emoji])
          ? [...reactions[emoji]]
          : [];

      const idx = currentUsers.indexOf(userId);
      if (idx > -1) {
        currentUsers.splice(idx, 1);
      } else {
        currentUsers.push(userId);
      }
      if (currentUsers.length > 0) {
        reactions[emoji] = currentUsers;
      } else {
        delete reactions[emoji];
      }

      const updated = await tx.workItemComment.update({
        where: { id: commentId },
        data: { reactions },
        include: {
          createdBy: { select: USER_MINIMAL_SELECT },
        },
      });
      return mapCommentAuthor(updated)!;
    });
  }

  async deleteComment(commentId: string) {
    return this.prismaService.workItemComment.delete({
      where: { id: commentId },
    });
  }

  async findProjectMemberRole(
    projectId: string,
    userId: string,
  ): Promise<string | null> {
    const member = await this.prismaService.projectMember.findUnique({
      where: {
        projectId_userId: { projectId, userId },
      },
      select: { role: true },
    });
    return member?.role ?? null;
  }
}

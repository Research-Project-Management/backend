import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { isUuid } from '@/core';
import { Role } from '@/modules/identity/authz';
import { PrismaService } from '@/core/infrastructure/database/prisma.service';
import { ChatCacheService, CachedMessage } from './chat-cache.service';
import { getUserConversations } from './chat-conversations';
import {
  buildMessageSnippet,
  formatColdMessage,
  inferAttachmentMessageType,
} from './chat-message.mapper';
import {
  ConversationType,
  ConversationMemberRole,
  FriendshipStatus,
  MessageType,
  Prisma,
} from '@prisma/client';

const USER_PROFILE_SELECT = {
  id: true,
  email: true,
  profile: { select: { name: true, avatar: true } },
} as const;

function mapConversationSpace<T extends { projectId?: string | null }>(
  conversation: T,
) {
  const { projectId, ...record } = conversation;
  return { ...record, spaceId: projectId ?? null };
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly chatCache: ChatCacheService,
  ) {}

  async getUserConversations(userId: string, spaceId?: string) {
    let projectId: string | undefined;
    if (spaceId) {
      const space = await this.prisma.space.findUnique({
        where: { id: spaceId },
        select: { projectId: true },
      });
      projectId = space?.projectId ?? undefined;
    }
    return getUserConversations(this.prisma, userId, projectId);
  }

  /**
   * Get or create a direct 1-1 conversation between two users.
   */
  async getOrCreateDirect(userId1: string, userId2: string) {
    if (userId1 === userId2) {
      throw new BadRequestException(
        'Cannot create direct conversation with yourself',
      );
    }

    if (this.prisma.friendship?.findFirst) {
      const blocked = await this.prisma.friendship.findFirst({
        where: {
          status: FriendshipStatus.blocked,
          OR: [
            { requesterId: userId1, addresseeId: userId2 },
            { requesterId: userId2, addresseeId: userId1 },
          ],
        },
        select: { id: true },
      });
      if (blocked) {
        throw new ForbiddenException('Cannot message a blocked user');
      }
    }

    const existing = await this.prisma.conversation.findFirst({
      where: {
        type: ConversationType.direct,
        AND: [
          { members: { some: { userId: userId1 } } },
          { members: { some: { userId: userId2 } } },
        ],
      },
      include: {
        members: { include: { user: { select: USER_PROFILE_SELECT } } },
      },
    });

    if (existing) {
      return mapConversationSpace(existing);
    }

    const created = await this.prisma.conversation.create({
      data: {
        type: ConversationType.direct,
        createdById: userId1,
        members: {
          create: [
            { userId: userId1, role: ConversationMemberRole.member },
            { userId: userId2, role: ConversationMemberRole.member },
          ],
        },
      },
      include: {
        members: { include: { user: { select: USER_PROFILE_SELECT } } },
      },
    });
    return mapConversationSpace(created);
  }

  /**
   * Create a custom group conversation.
   */
  async createGroup(
    userId: string,
    dto: { name: string; avatar?: string; memberIds?: string[] },
  ) {
    const cleanName = dto.name.trim();
    if (!cleanName) {
      throw new BadRequestException('Group name is required');
    }

    const memberSet = new Set<string>([userId]);
    if (dto.memberIds && Array.isArray(dto.memberIds)) {
      dto.memberIds.forEach((id) => memberSet.add(id));
    }

    const created = await this.prisma.conversation.create({
      data: {
        type: ConversationType.group,
        name: cleanName,
        avatar: dto.avatar || null,
        createdById: userId,
        members: {
          create: Array.from(memberSet).map((uId) => ({
            userId: uId,
            role:
              uId === userId
                ? ConversationMemberRole.owner
                : ConversationMemberRole.member,
          })),
        },
      },
      include: {
        members: { include: { user: { select: USER_PROFILE_SELECT } } },
      },
    });
    return mapConversationSpace(created);
  }

  /**
   * Verify if user has permission to view and send messages in a conversation.
   */
  async verifyConversationAccess(conversationId: string, userId: string) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        members: { where: { userId } },
        project: {
          include: {
            members: { where: { userId } },
          },
        },
      },
    });

    if (!conv) {
      throw new NotFoundException('Conversation not found');
    }

    if (conv.type !== ConversationType.project_channel) {
      if (conv.members.length === 0) {
        throw new ForbiddenException(
          'You are not a member of this conversation',
        );
      }
      return conv;
    }

    if (conv.project?.deletedAt) {
      throw new NotFoundException('Project not found');
    }

    const projectMember = conv.project?.members.find(
      (member) => member.userId === userId,
    );
    if (!projectMember) {
      throw new ForbiddenException(
        'You do not have access to this project channel',
      );
    }
    const isProjectOwner = projectMember.role === Role.OWNER;

    if (conv.members.length === 0) {
      await this.prisma.conversationMember.upsert({
        where: {
          conversationId_userId: { conversationId, userId },
        },
        update: {},
        create: {
          conversationId,
          userId,
          role: isProjectOwner
            ? ConversationMemberRole.owner
            : ConversationMemberRole.member,
        },
      });
    }

    return conv;
  }

  async verifyConversationMember(conversationId: string, userId: string) {
    return this.verifyConversationAccess(conversationId, userId);
  }

  /**
   * Resolve all member userIds for targeted user:<id> notification fan-out.
   */
  async getConversationMemberIds(conversationId: string): Promise<string[]> {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        type: true,
        members: { select: { userId: true } },
        project: {
          select: {
            createdById: true,
            members: { select: { userId: true } },
          },
        },
      },
    });

    if (!conv) {
      return [];
    }

    if (conv.type === ConversationType.project_channel && conv.project) {
      const activeProjectMembers = new Set<string>();
      if (conv.project.createdById) {
        activeProjectMembers.add(conv.project.createdById);
      }
      for (const pm of conv.project.members) {
        activeProjectMembers.add(pm.userId);
      }
      return Array.from(activeProjectMembers);
    }

    return conv.members.map((m) => m.userId);
  }

  /**
   * Get messages with 2-tier architecture (Hot Cache Redis RAM -> Cold Storage PostgreSQL).
   */
  async getMessages(
    conversationId: string,
    userId: string,
    cursor?: string,
    limit = 25,
  ): Promise<{ messages: CachedMessage[]; nextCursor: string | null }> {
    await this.verifyConversationAccess(conversationId, userId);

    const safeLimit = Number.isFinite(limit) ? limit : 25;
    const boundedLimit = Math.min(Math.max(1, safeLimit), 50);

    let cursorDate: Date | undefined;
    if (cursor) {
      cursorDate = new Date(cursor);
      if (Number.isNaN(cursorDate.getTime())) {
        throw new BadRequestException('Invalid cursor timestamp');
      }
    }

    if (!cursor) {
      const cached = await this.chatCache.getRecentMessages(
        conversationId,
        boundedLimit,
      );
      if (cached && cached.length > 0) {
        const nextCursor =
          cached.length >= boundedLimit
            ? cached[cached.length - 1].createdAt
            : null;
        return {
          messages: cached,
          nextCursor,
        };
      }
    }

    const where: Prisma.MessageWhereInput = {
      conversationId,
      isDeleted: false,
      ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
    };

    const messages = await this.prisma.message.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: boundedLimit,
      include: {
        sender: { select: USER_PROFILE_SELECT },
        reactions: { select: { id: true, userId: true, emoji: true } },
        replyTo: {
          select: {
            id: true,
            content: true,
            sender: { select: { profile: { select: { name: true } } } },
          },
        },
      },
    });

    const formatted: CachedMessage[] = messages.map(formatColdMessage);

    if (!cursor && formatted.length > 0) {
      this.chatCache
        .cacheRecentMessages(conversationId, formatted)
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Failed to backfill chat cache: ${message}`);
        });
    }

    const nextCursor =
      formatted.length >= boundedLimit
        ? formatted[formatted.length - 1].createdAt
        : null;

    return {
      messages: formatted,
      nextCursor,
    };
  }

  /**
   * Send a new message: Persists in DB, pushes to Redis hot cache, updates conversation snippet.
   */
  async sendMessage(
    conversationId: string,
    senderId: string,
    dto: {
      content?: string;
      type?: MessageType;
      attachments?: unknown[];
      replyToId?: string;
    },
  ): Promise<CachedMessage> {
    const cleanContent = (dto.content || '').trim();
    const attachments = dto.attachments ?? [];
    const hasAttachments = attachments.length > 0;
    if (!cleanContent && !hasAttachments) {
      throw new BadRequestException('Message cannot be empty');
    }

    const conv = await this.verifyConversationAccess(conversationId, senderId);

    if (
      conv.type === ConversationType.direct &&
      this.prisma.friendship?.findFirst &&
      this.prisma.conversationMember?.findMany
    ) {
      const members = await this.prisma.conversationMember.findMany({
        where: { conversationId },
        select: { userId: true },
      });
      const peerId = members.find((m) => m.userId !== senderId)?.userId;
      if (peerId) {
        const blocked = await this.prisma.friendship.findFirst({
          where: {
            status: FriendshipStatus.blocked,
            OR: [
              { requesterId: senderId, addresseeId: peerId },
              { requesterId: peerId, addresseeId: senderId },
            ],
          },
          select: { id: true },
        });
        if (blocked) {
          throw new ForbiddenException('Cannot message a blocked user');
        }
      }
    }

    if (dto.replyToId) {
      if (!isUuid(dto.replyToId)) {
        throw new BadRequestException('Invalid replyToId');
      }
      if (this.prisma.message?.findFirst) {
        const targetReply = await this.prisma.message.findFirst({
          where: {
            id: dto.replyToId,
            conversationId,
            isDeleted: false,
          },
          select: { id: true },
        });
        if (!targetReply) {
          throw new BadRequestException(
            'Reply target message does not belong to this conversation',
          );
        }
      }
    }

    const messageType =
      dto.type ??
      (hasAttachments
        ? inferAttachmentMessageType(attachments)
        : MessageType.text);

    const sender = await this.prisma.user.findUnique({
      where: { id: senderId },
      select: USER_PROFILE_SELECT,
    });

    const senderName =
      sender?.profile?.name || sender?.email.split('@')[0] || 'User';

    const msg = await this.prisma.message.create({
      data: {
        conversationId,
        senderId,
        type: messageType,
        content: cleanContent,
        attachments: attachments as Prisma.InputJsonValue,
        replyToId: dto.replyToId || null,
      },
      include: {
        reactions: true,
        replyTo: {
          select: {
            id: true,
            content: true,
            sender: { select: { profile: { select: { name: true } } } },
          },
        },
      },
    });

    const snippet = buildMessageSnippet(cleanContent, messageType, attachments);

    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: msg.createdAt,
        lastMessageSnippet: snippet,
        lastSenderName: senderName,
      },
    });

    await this.prisma.conversationMember.updateMany({
      where: { conversationId, userId: senderId },
      data: { lastReadAt: msg.createdAt },
    });

    const cached: CachedMessage = {
      id: msg.id,
      conversationId: msg.conversationId,
      senderId: msg.senderId,
      type: msg.type,
      content: msg.content,
      attachments: msg.attachments,
      replyToId: msg.replyToId,
      replyTo: msg.replyTo
        ? {
            id: msg.replyTo.id,
            content: msg.replyTo.content,
            sender: { name: msg.replyTo.sender.profile?.name || null },
          }
        : null,
      isEdited: msg.isEdited,
      isDeleted: msg.isDeleted,
      createdAt: msg.createdAt.toISOString(),
      updatedAt: msg.updatedAt.toISOString(),
      sender: {
        id: senderId,
        email: sender?.email,
        name: senderName,
        avatar: sender?.profile?.avatar || null,
      },
      reactions: [],
    };

    await this.chatCache.pushMessage(conversationId, cached);
    return cached;
  }

  /**
   * Mark conversation as read for the user.
   */
  async markAsRead(conversationId: string, userId: string) {
    await this.verifyConversationAccess(conversationId, userId);

    const now = new Date();
    await this.prisma.conversationMember.updateMany({
      where: { conversationId, userId },
      data: { lastReadAt: now },
    });
    return { success: true, lastReadAt: now.toISOString() };
  }

  /**
   * Add reaction emoji to a message.
   */
  async addReaction(messageId: string, userId: string, emoji: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId },
    });

    if (!msg) {
      throw new NotFoundException('Message not found');
    }

    await this.verifyConversationAccess(msg.conversationId, userId);

    const reaction = await this.prisma.messageReaction.upsert({
      where: {
        messageId_userId_emoji: {
          messageId,
          userId,
          emoji,
        },
      },
      update: {},
      create: {
        messageId,
        userId,
        emoji,
      },
    });

    await this.chatCache.invalidate(msg.conversationId);
    return { reaction, conversationId: msg.conversationId };
  }

  /**
   * Remove reaction emoji from a message.
   */
  async removeReaction(messageId: string, userId: string, emoji: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId },
    });

    if (!msg) {
      throw new NotFoundException('Message not found');
    }

    await this.verifyConversationAccess(msg.conversationId, userId);

    await this.prisma.messageReaction.deleteMany({
      where: {
        messageId,
        userId,
        emoji,
      },
    });

    await this.chatCache.invalidate(msg.conversationId);
    return { success: true, conversationId: msg.conversationId };
  }
}

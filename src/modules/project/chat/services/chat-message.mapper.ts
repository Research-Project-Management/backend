import { ConversationType, MessageType } from '@prisma/client';
import type { CachedMessage } from './chat-cache.service';

interface RawAttachmentLike {
  readonly type?: string;
  readonly mimeType?: string;
  readonly url?: string;
  readonly name?: string;
}

function asAttachmentLike(raw: unknown): RawAttachmentLike | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  return {
    type: typeof rec.type === 'string' ? rec.type : undefined,
    mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : undefined,
    url: typeof rec.url === 'string' ? rec.url : undefined,
    name: typeof rec.name === 'string' ? rec.name : undefined,
  };
}

export function inferAttachmentMessageType(
  attachments: readonly unknown[],
): MessageType {
  const allImages = attachments.every((raw) => {
    const att = asAttachmentLike(raw);
    if (!att) return false;
    return (
      att.type === 'image' ||
      Boolean(att.mimeType?.startsWith('image/')) ||
      /\.(png|jpe?g|gif|webp|svg)$/i.test(att.url ?? att.name ?? '')
    );
  });
  return allImages ? MessageType.image : MessageType.file;
}

export function buildMessageSnippet(
  cleanContent: string,
  messageType: MessageType,
  attachments?: readonly unknown[],
): string {
  const snippet = cleanContent.slice(0, 150);
  if (snippet || !attachments || attachments.length === 0) {
    return snippet;
  }
  const firstAtt = asAttachmentLike(attachments[0]);
  if (
    firstAtt?.type === 'experiment_run' ||
    firstAtt?.mimeType === 'application/x-flux-experiment-run'
  ) {
    return `[Experiment: ${firstAtt.name || 'Run'}]`;
  }
  return messageType === MessageType.image
    ? '[Image]'
    : `[File: ${firstAtt?.name || 'Attachment'}]`;
}

export interface StandardMembershipRow {
  readonly isMuted: boolean;
  readonly isPinned: boolean;
  readonly conversation: {
    readonly id: string;
    readonly type: ConversationType;
    readonly name: string | null;
    readonly topic: string | null;
    readonly avatar: string | null;
    readonly projectId: string | null;
    readonly isDefault: boolean;
    readonly lastMessageAt: Date | null;
    readonly lastMessageSnippet: string | null;
    readonly lastSenderName: string | null;
    readonly updatedAt: Date;
    readonly members: ReadonlyArray<{
      readonly userId: string;
      readonly user: {
        readonly id: string;
        readonly email: string;
        readonly profile: {
          readonly name: string | null;
          readonly avatar: string | null;
        } | null;
      };
    }>;
  };
}

export function formatStandardConversation(
  m: StandardMembershipRow,
  userId: string,
  unreadCount: number,
) {
  const conv = m.conversation;
  let title = conv.name;
  let avatar = conv.avatar;
  let otherUser: {
    id: string;
    email: string;
    name: string;
    avatar: string | null;
  } | null = null;

  if (conv.type === ConversationType.direct) {
    const otherMember = conv.members.find((mem) => mem.userId !== userId);
    if (otherMember) {
      const profile = otherMember.user.profile;
      const resolvedTitle =
        profile?.name || otherMember.user.email.split('@')[0];
      title = resolvedTitle;
      avatar = profile?.avatar || null;
      otherUser = {
        id: otherMember.user.id,
        email: otherMember.user.email,
        name: resolvedTitle,
        avatar,
      };
    }
  }

  return {
    id: conv.id,
    type: conv.type,
    name: title || 'Conversation',
    topic: conv.topic,
    avatar,
    projectId: conv.projectId,
    isDefault: conv.isDefault,
    otherUser,
    memberCount: conv.members.length,
    lastMessageAt: conv.lastMessageAt,
    lastMessageSnippet: conv.lastMessageSnippet,
    lastSenderName: conv.lastSenderName,
    unreadCount,
    isMuted: m.isMuted,
    isPinned: m.isPinned,
    updatedAt: conv.updatedAt,
  };
}

export interface ColdMessageRow {
  readonly id: string;
  readonly conversationId: string;
  readonly senderId: string;
  readonly type: MessageType;
  readonly content: string;
  readonly attachments: unknown;
  readonly replyToId: string | null;
  readonly replyTo: {
    readonly id: string;
    readonly content: string;
    readonly sender: {
      readonly profile: { readonly name: string | null } | null;
    };
  } | null;
  readonly isEdited: boolean;
  readonly isDeleted: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly sender: {
    readonly id: string;
    readonly email: string;
    readonly profile: {
      readonly name: string | null;
      readonly avatar: string | null;
    } | null;
  };
  readonly reactions: Array<{
    id: string;
    userId: string;
    emoji: string;
  }>;
}

export function formatColdMessage(m: ColdMessageRow): CachedMessage {
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    type: m.type,
    content: m.content,
    attachments: m.attachments,
    replyToId: m.replyToId,
    replyTo: m.replyTo
      ? {
          id: m.replyTo.id,
          content: m.replyTo.content,
          sender: {
            name: m.replyTo.sender.profile?.name || null,
          },
        }
      : null,
    isEdited: m.isEdited,
    isDeleted: m.isDeleted,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    sender: {
      id: m.sender.id,
      email: m.sender.email,
      name: m.sender.profile?.name || m.sender.email.split('@')[0],
      avatar: m.sender.profile?.avatar || null,
    },
    reactions: m.reactions,
  };
}

import { PrismaService } from '@/core/infrastructure/database/prisma.service';
import {
  collectUnreadThresholds,
  queryUnreadCountsByThreshold,
} from './chat-unread.helper';
import { formatStandardConversation } from './chat-message.mapper';
import { ConversationType } from '@prisma/client';

const USER_PROFILE_SELECT = {
  id: true,
  email: true,
  profile: { select: { name: true, avatar: true } },
} as const;

/** Read and shape the conversations visible to one user. */
export async function getUserConversations(
  prisma: PrismaService,
  userId: string,
  projectId?: string,
) {
  const [standardMemberships, userProjects] = await Promise.all([
    prisma.conversationMember.findMany({
      where: {
        userId,
        conversation: {
          type: { in: [ConversationType.direct, ConversationType.group] },
        },
      },
      include: {
        conversation: {
          include: {
            members: { include: { user: { select: USER_PROFILE_SELECT } } },
          },
        },
      },
      orderBy: { conversation: { lastMessageAt: 'desc' } },
    }),
    prisma.project.findMany({
      where: {
        deletedAt: null,
        ...(projectId ? { id: projectId } : {}),
        OR: [{ createdById: userId }, { members: { some: { userId } } }],
      },
      select: { id: true, name: true, identifier: true },
    }),
  ]);

  const projectIds = userProjects.map((project) => project.id);
  const projectMap = new Map(
    userProjects.map((project) => [project.id, project]),
  );
  const projectChannels = projectIds.length
    ? await prisma.conversation.findMany({
        where: {
          projectId: { in: projectIds },
          type: ConversationType.project_channel,
        },
        include: { members: { where: { userId } } },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      })
    : [];

  const unreadThresholds = collectUnreadThresholds([
    ...standardMemberships.map((membership) => ({
      conversationId: membership.conversation.id,
      lastMessageAt: membership.conversation.lastMessageAt,
      lastReadAt: membership.lastReadAt,
    })),
    ...projectChannels.map((channel) => ({
      conversationId: channel.id,
      lastMessageAt: channel.lastMessageAt,
      lastReadAt: channel.members[0]?.lastReadAt ?? null,
    })),
  ]);
  const unreadCountMap = await queryUnreadCountsByThreshold(
    prisma,
    userId,
    unreadThresholds,
  );

  const formattedStandard = standardMemberships.map((membership) =>
    formatStandardConversation(
      membership,
      userId,
      unreadCountMap.get(membership.conversation.id) ?? 0,
    ),
  );
  const formattedChannels = projectChannels.map((channel) => {
    const membership = channel.members[0];
    const project = channel.projectId
      ? projectMap.get(channel.projectId)
      : null;
    return {
      id: channel.id,
      type: channel.type,
      name: channel.name || 'general',
      topic: channel.topic,
      avatar: channel.avatar,
      spaceId: channel.projectId,
      spaceName: project?.name || 'Project',
      spaceIdentifier: project?.identifier || '',
      isDefault: channel.isDefault,
      otherUser: null,
      memberCount: 0,
      lastMessageAt: channel.lastMessageAt,
      lastMessageSnippet: channel.lastMessageSnippet,
      lastSenderName: channel.lastSenderName,
      unreadCount: unreadCountMap.get(channel.id) ?? 0,
      isMuted: membership?.isMuted || false,
      isPinned: membership?.isPinned || false,
      updatedAt: channel.updatedAt,
    };
  });

  return {
    directs: formattedStandard.filter(
      (conversation) => conversation.type === ConversationType.direct,
    ),
    groups: formattedStandard.filter(
      (conversation) => conversation.type === ConversationType.group,
    ),
    projectChannels: formattedChannels,
  };
}

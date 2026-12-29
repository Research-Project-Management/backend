import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '@/core/infrastructure/database/prisma.service';
import { RedisCacheService, isUuid } from '@/core';
import { RolePolicy, Role } from '@/modules/identity/authz';
import { ConversationType, ConversationMemberRole } from '@prisma/client';
import { CHAT_REDIS_KEYS } from '../constants/redis-keys.constant';
import {
  collectUnreadThresholds,
  queryUnreadCountsByThreshold,
} from './chat-unread.helper';

export interface ProjectChannelSummary {
  id: string;
  type: ConversationType;
  name: string | null;
  topic: string | null;
  spaceId: string | null;
  isDefault: boolean;
  memberCount: number;
  unreadCount: number;
  isMuted: boolean;
  isPinned: boolean;
  updatedAt: string;
}

@Injectable()
export class ProjectChannelService {
  /** Single-flight coalescer preventing channel-list stampede under high concurrency */
  private readonly inflightChannels = new Map<
    string,
    Promise<ProjectChannelSummary[]>
  >();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  private async invalidateProjectChannelsCache(
    projectId: string,
    userId?: string,
  ): Promise<void> {
    if (!this.cache) return;
    try {
      if (typeof this.cache.delPattern === 'function') {
        await this.cache.delPattern(
          CHAT_REDIS_KEYS.projectChannelsPattern(projectId),
        );
      } else if (userId) {
        await this.cache.del(
          CHAT_REDIS_KEYS.projectChannels(projectId, userId),
        );
      }
    } catch (_err) {
      // Best-effort cache invalidation
    }
  }

  /**
   * Check if user is a member or owner of the project.
   */
  async checkProjectAccess(
    projectId: string,
    userId: string,
  ): Promise<boolean> {
    if (!isUuid(projectId)) {
      throw new BadRequestException('Invalid projectId UUID');
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      include: {
        members: {
          where: { userId },
        },
      },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const member = project.members[0];
    if (!member) {
      throw new ForbiddenException('You are not a member of this project');
    }

    return true;
  }

  /**
   * Check if user has admin/owner/coordinator privileges in the project.
   */
  async checkProjectAdmin(projectId: string, userId: string): Promise<boolean> {
    if (!isUuid(projectId)) {
      throw new BadRequestException('Invalid projectId UUID');
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      include: {
        members: {
          where: { userId },
        },
      },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const member = project.members[0];
    if (
      member?.role &&
      RolePolicy.satisfiesMinRole(member.role as Role, Role.COORDINATOR)
    ) {
      return true;
    }

    throw new ForbiddenException(
      'Only project owners or coordinators can perform this action',
    );
  }

  /**
   * Enable chat for a project. Automatically provisions the default `#general` channel
   * and populates members from the ProjectMember table.
   */
  async enableProjectChat(projectId: string, userId: string) {
    await this.checkProjectAdmin(projectId, userId);

    // Check if general channel already exists
    let generalChannel = await this.prisma.conversation.findFirst({
      where: {
        projectId,
        type: ConversationType.project_channel,
        isDefault: true,
      },
    });

    // Fetch all current project members
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { members: true },
    });

    const userIds = new Set<string>();
    project?.members.forEach((m) => userIds.add(m.userId));

    if (!generalChannel) {
      generalChannel = await this.prisma.conversation.create({
        data: {
          type: ConversationType.project_channel,
          name: 'general',
          topic: 'General project discussions and coordination',
          projectId,
          isDefault: true,
          createdById: userId,
          members: {
            create: Array.from(userIds).map((uId) => ({
              userId: uId,
              role:
                uId === userId
                  ? ConversationMemberRole.owner
                  : ConversationMemberRole.member,
            })),
          },
        },
      });
    } else if (userIds.size > 0) {
      // Sync any missing members into the channel in a single bulk insert
      const channelId = generalChannel.id;
      await this.prisma.conversationMember.createMany({
        data: Array.from(userIds).map((uId) => ({
          conversationId: channelId,
          userId: uId,
          role:
            uId === userId
              ? ConversationMemberRole.owner
              : ConversationMemberRole.member,
        })),
        skipDuplicates: true,
      });
    }

    const { projectId: channelSpaceId, ...channelRecord } = generalChannel;
    return { ...channelRecord, spaceId: channelSpaceId };
  }

  /**
   * Create a new custom channel within the project.
   */
  async createChannel(
    projectId: string,
    userId: string,
    dto: { name: string; topic?: string },
  ) {
    await this.checkProjectAdmin(projectId, userId);

    const cleanName = dto.name
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/\s+/g, '-');
    if (!cleanName) {
      throw new BadRequestException('Channel name is invalid');
    }

    // Check duplicate channel name in same project
    const existing = await this.prisma.conversation.findFirst({
      where: {
        projectId,
        name: cleanName,
        type: ConversationType.project_channel,
      },
    });

    if (existing) {
      throw new BadRequestException(
        `Channel #${cleanName} already exists in this project`,
      );
    }

    // Fetch project members to enroll
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      include: { members: true },
    });

    const userIds = new Set<string>();
    if (project?.createdById) userIds.add(project.createdById);
    project?.members.forEach((m) => userIds.add(m.userId));

    const created = await this.prisma.conversation.create({
      data: {
        type: ConversationType.project_channel,
        name: cleanName,
        topic: dto.topic?.trim() || null,
        projectId,
        isDefault: false,
        createdById: userId,
        members: {
          create: Array.from(userIds).map((uId) => ({
            userId: uId,
            role:
              uId === userId
                ? ConversationMemberRole.owner
                : ConversationMemberRole.member,
          })),
        },
      },
    });
    await this.invalidateProjectChannelsCache(projectId, userId);
    const { projectId: channelSpaceId, ...channelRecord } = created;
    return { ...channelRecord, spaceId: channelSpaceId };
  }

  /**
   * Delete a channel (default channel cannot be deleted).
   */
  async updateChannel(
    projectId: string,
    channelId: string,
    userId: string,
    dto: { name?: string; topic?: string },
  ) {
    await this.checkProjectAdmin(projectId, userId);

    if (!isUuid(channelId)) {
      throw new NotFoundException('Channel not found in this project');
    }

    const channel = await this.prisma.conversation.findUnique({
      where: { id: channelId },
    });

    if (!channel || channel.projectId !== projectId) {
      throw new NotFoundException('Channel not found in this project');
    }

    const nextName = dto.name !== undefined ? dto.name.trim() : undefined;
    if (nextName !== undefined && !nextName) {
      throw new BadRequestException('Channel name cannot be empty');
    }

    const updated = await this.prisma.conversation.update({
      where: { id: channelId },
      data: {
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(dto.topic !== undefined ? { topic: dto.topic.trim() } : {}),
      },
      include: {
        _count: { select: { members: true } },
      },
    });

    await this.invalidateProjectChannelsCache(projectId, userId);

    const { _count: updatedCounts } = updated;
    return {
      id: updated.id,
      type: updated.type,
      name: updated.name,
      topic: updated.topic,
      spaceId: updated.projectId,
      isDefault: updated.isDefault,
      memberCount: updatedCounts?.members || 1,
    };
  }

  async deleteChannel(projectId: string, channelId: string, userId: string) {
    await this.checkProjectAdmin(projectId, userId);

    if (!isUuid(channelId)) {
      throw new NotFoundException('Channel not found in this project');
    }

    const channel = await this.prisma.conversation.findUnique({
      where: { id: channelId },
    });

    if (!channel || channel.projectId !== projectId) {
      throw new NotFoundException('Channel not found in this project');
    }

    if (channel.isDefault) {
      throw new BadRequestException(
        'Default #general channel cannot be deleted',
      );
    }

    await this.prisma.conversation.delete({
      where: { id: channelId },
    });

    await this.invalidateProjectChannelsCache(projectId, userId);

    return { success: true };
  }

  /**
   * Get all channels of a project. Automatically provisions default #general channel if none exists.
   */
  async getProjectChannels(
    projectId: string,
    userId: string,
  ): Promise<ProjectChannelSummary[]> {
    await this.checkProjectAccess(projectId, userId);

    const cacheKey = CHAT_REDIS_KEYS.projectChannels(projectId, userId);
    if (this.cache) {
      let cached: ProjectChannelSummary[] | null | undefined;
      try {
        cached = await this.cache.get<ProjectChannelSummary[]>(cacheKey);
      } catch (_err) {
        // Fallback to DB on cache error
      }
      if (Array.isArray(cached)) return cached;
    }

    const existingFlight = this.inflightChannels.get(projectId);
    if (existingFlight) {
      await existingFlight;
      return this.listProjectChannels(projectId, userId);
    }

    const loadPromise = (async () => {
      let channels = await this.prisma.conversation.findMany({
        where: {
          projectId,
          type: ConversationType.project_channel,
        },
        include: {
          members: {
            where: { userId },
            select: {
              lastReadAt: true,
              isMuted: true,
              isPinned: true,
            },
          },
          _count: {
            select: { members: true },
          },
        },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
        take: 100,
      });

      if (channels.length === 0) {
        // Auto-provision default #general channel atomically across project members
        const project = await this.prisma.project.findFirst({
          where: { id: projectId, deletedAt: null },
          include: { members: true },
        });

        if (project) {
          const userIds = new Set<string>();
          if (project.createdById) userIds.add(project.createdById);
          project.members.forEach((m) => userIds.add(m.userId));
          if (userId) userIds.add(userId);

          const newChannel = await this.prisma.$transaction(async (tx) => {
            const existingGeneral = await tx.conversation.findFirst({
              where: {
                projectId,
                type: ConversationType.project_channel,
              },
              include: {
                members: {
                  where: { userId },
                  select: {
                    lastReadAt: true,
                    isMuted: true,
                    isPinned: true,
                  },
                },
                _count: {
                  select: { members: true },
                },
              },
            });
            if (existingGeneral) return existingGeneral;

            return tx.conversation.create({
              data: {
                type: ConversationType.project_channel,
                name: 'general',
                topic: 'General project discussions and coordination',
                projectId,
                isDefault: true,
                createdById: project.createdById || userId,
                members: {
                  create: Array.from(userIds).map((uId) => ({
                    userId: uId,
                    role:
                      uId === (project.createdById || userId)
                        ? ConversationMemberRole.owner
                        : ConversationMemberRole.member,
                  })),
                },
              },
              include: {
                members: {
                  where: { userId },
                  select: {
                    lastReadAt: true,
                    isMuted: true,
                    isPinned: true,
                  },
                },
                _count: {
                  select: { members: true },
                },
              },
            });
          });
          channels = [newChannel];
        }
      }

      const unreadThresholds = collectUnreadThresholds(
        channels.map((ch) => ({
          conversationId: ch.id,
          lastMessageAt: ch.lastMessageAt,
          lastReadAt: ch.members?.[0]?.lastReadAt ?? null,
        })),
      );

      const [projectInfo, unreadCountMap] = await Promise.all([
        this.prisma.project.findUnique({
          where: { id: projectId },
          select: { name: true, identifier: true },
        }),
        queryUnreadCountsByThreshold(this.prisma, userId, unreadThresholds),
      ]);

      const mapped = channels.map((ch) => {
        const membership = ch.members?.[0];
        const { _count: chCounts } = ch;
        return {
          id: ch.id,
          type: ch.type,
          name: ch.name,
          topic: ch.topic,
          avatar: ch.avatar,
          spaceId: ch.projectId,
          spaceName: projectInfo?.name || null,
          spaceIdentifier: projectInfo?.identifier || null,
          isDefault: ch.isDefault,
          memberCount: chCounts?.members || 1,
          unreadCount: unreadCountMap.get(ch.id) ?? 0,
          isMuted: membership?.isMuted || false,
          isPinned: membership?.isPinned || false,
          updatedAt: ch.updatedAt
            ? ch.updatedAt.toISOString()
            : new Date().toISOString(),
        };
      });

      if (this.cache) {
        try {
          await this.cache.set(
            cacheKey,
            mapped,
            CHAT_REDIS_KEYS.projectChannelsTtlSeconds,
          );
        } catch (_err) {
          // Best-effort cache write
        }
      }

      return mapped;
    })().finally(() => {
      this.inflightChannels.delete(projectId);
    });

    this.inflightChannels.set(projectId, loadPromise);
    return loadPromise;
  }

  async listProjectChannels(
    projectId: string,
    userId: string,
  ): Promise<ProjectChannelSummary[]> {
    return this.getProjectChannels(projectId, userId);
  }
}

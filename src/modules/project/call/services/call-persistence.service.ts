import { Injectable } from '@nestjs/common';
import {
  CallMode,
  CallStatus,
  CallType,
  FriendshipStatus,
} from '@prisma/client';
import { PrismaService } from '@/core/infrastructure/database/prisma.service';
import type {
  CallParticipantProfile,
  DomainCallMode,
  DomainCallStatus,
  DomainCallType,
  DomainConversationType,
} from '../domain/call.types';

@Injectable()
export class CallPersistenceService {
  constructor(private readonly prisma: PrismaService) {}

  public async isBlockedPair(userA: string, userB: string): Promise<boolean> {
    const blocked = await this.prisma.friendship.findFirst({
      where: {
        status: FriendshipStatus.blocked,
        OR: [
          { requesterId: userA, addresseeId: userB },
          { requesterId: userB, addresseeId: userA },
        ],
      },
      select: { id: true },
    });
    return Boolean(blocked);
  }

  public async createBusyRecord(params: {
    conversationId: string;
    initiatorId: string;
    callType: DomainCallType;
    now: Date;
  }) {
    return this.prisma.callSession.create({
      data: {
        conversationId: params.conversationId,
        initiatorId: params.initiatorId,
        type: params.callType,
        mode: CallMode.direct,
        status: CallStatus.busy,
        startedAt: params.now,
        endedAt: params.now,
        durationSeconds: 0,
        endReason: 'busy',
      },
    });
  }

  public async createSession(params: {
    conversationId: string;
    initiatorId: string;
    callType: DomainCallType;
    mode: DomainCallMode;
    status: DomainCallStatus;
    now: Date;
  }) {
    return this.prisma.callSession.create({
      data: {
        conversationId: params.conversationId,
        initiatorId: params.initiatorId,
        type: params.callType,
        mode: params.mode,
        status: params.status,
        startedAt: params.now,
        answeredAt: params.mode === 'huddle' ? params.now : null,
        participants: {
          create: {
            userId: params.initiatorId,
            joinedAt: params.now,
          },
        },
      },
    });
  }

  public async markAccepted(callId: string, userId: string, now: Date) {
    await this.prisma.$transaction([
      this.prisma.callSession.update({
        where: { id: callId },
        data: {
          status: CallStatus.active,
          answeredAt: now,
        },
      }),
      this.prisma.callParticipant.upsert({
        where: { callId_userId: { callId, userId } },
        create: { callId, userId, joinedAt: now, leftAt: null },
        update: { joinedAt: now, leftAt: null },
      }),
    ]);
  }

  public async upsertParticipant(callId: string, userId: string, now: Date) {
    return this.prisma.callParticipant.upsert({
      where: { callId_userId: { callId, userId } },
      create: { callId, userId, joinedAt: now, leftAt: null },
      update: { joinedAt: now, leftAt: null },
    });
  }

  public async markParticipantLeft(callId: string, userId: string, now: Date) {
    return this.prisma.callParticipant.updateMany({
      where: { callId, userId, leftAt: null },
      data: { leftAt: now },
    });
  }

  public async finalizeSession(params: {
    callId: string;
    status: DomainCallStatus;
    endedAt: Date;
    durationSeconds: number;
    endReason: string;
  }): Promise<{ count: number }> {
    const [updated] = await this.prisma.$transaction([
      this.prisma.callSession.updateMany({
        where: {
          id: params.callId,
          status: { in: [CallStatus.ringing, CallStatus.active] },
        },
        data: {
          status: params.status,
          endedAt: params.endedAt,
          durationSeconds: params.durationSeconds,
          endReason: params.endReason,
        },
      }),
      this.prisma.callParticipant.updateMany({
        where: { callId: params.callId, leftAt: null },
        data: { leftAt: params.endedAt },
      }),
    ]);
    return { count: updated.count };
  }

  public async getParticipantProfile(
    userId: string,
    camEnabled: boolean,
  ): Promise<CallParticipantProfile> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        profile: { select: { name: true, avatar: true } },
      },
    });
    const name =
      user?.profile?.name || user?.email.split('@')[0] || 'Collaborator';
    return {
      userId,
      name,
      avatar: user?.profile?.avatar || null,
      micEnabled: true,
      camEnabled,
      screenSharing: false,
      joinedAt: new Date().toISOString(),
    };
  }

  public async resolveConversationName(
    rawName: string | null,
    convType: DomainConversationType,
    directTargetUserId: string | null,
  ): Promise<string> {
    if (convType !== 'direct') {
      return rawName || 'Channel';
    }
    if (!directTargetUserId) {
      return rawName || 'Direct Call';
    }
    const target = await this.prisma.user.findUnique({
      where: { id: directTargetUserId },
      select: {
        email: true,
        profile: { select: { name: true } },
      },
    });
    return (
      target?.profile?.name || target?.email.split('@')[0] || 'Direct Call'
    );
  }

  public async getHistory(conversationId: string, limit: number) {
    return this.prisma.callSession.findMany({
      where: { conversationId },
      orderBy: { startedAt: 'desc' },
      take: Math.min(Math.max(1, limit), 50),
      include: {
        initiator: {
          select: {
            id: true,
            email: true,
            profile: { select: { name: true, avatar: true } },
          },
        },
        participants: {
          include: {
            user: {
              select: {
                id: true,
                email: true,
                profile: { select: { name: true, avatar: true } },
              },
            },
          },
        },
      },
    });
  }
}

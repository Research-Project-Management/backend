import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConversationType } from '@prisma/client';
import { ChatService } from '@/modules/project/chat/services/chat.service';
import type { CachedMessage } from '@/modules/project/chat/services/chat-cache.service';
import {
  MAX_HUDDLE_MESH_PARTICIPANTS,
  canTransitionCallStatus,
  computeCallDurationSeconds,
  isTerminalCallStatus,
  resolveCallMode,
  upsertCallParticipant,
} from '../domain/call-state.domain';
import { sendCallLogMessage } from './call-log.helper';
import type {
  ActiveCallState,
  CallParticipantProfile,
  CallTransitionOutcome as DomainCallTransitionOutcome,
  DomainCallStatus,
  DomainCallType,
  DomainConversationType,
  InitiateCallOutcome as DomainInitiateCallOutcome,
} from '../domain/call.types';
import { CallPersistenceService } from './call-persistence.service';
import { CallStateStoreService } from './call-state-store.service';

export type InitiateCallOutcome = DomainInitiateCallOutcome<CachedMessage>;
export type CallTransitionOutcome = DomainCallTransitionOutcome<CachedMessage>;

@Injectable()
export class CallService {
  private readonly logger = new Logger(CallService.name);

  constructor(
    private readonly callRepo: CallPersistenceService,
    private readonly chatService: ChatService,
    private readonly stateStore: CallStateStoreService,
  ) {}

  public async initiateCall(
    conversationId: string,
    initiatorId: string,
    callType: DomainCallType,
  ): Promise<InitiateCallOutcome> {
    return this.stateStore.withSessionLock(
      `conv:${conversationId}`,
      async () => {
        const conv = await this.chatService.verifyConversationAccess(
          conversationId,
          initiatorId,
        );
        const convType = conv.type;
        const mode = resolveCallMode(convType);
        const memberIds =
          await this.chatService.getConversationMemberIds(conversationId);

        const existingConvCallId =
          await this.stateStore.getConvActiveCallId(conversationId);
        if (existingConvCallId) {
          const existing = await this.stateStore.getSession(existingConvCallId);
          if (existing && !isTerminalCallStatus(existing.status)) {
            if (mode === 'huddle') {
              const joined = await this.joinHuddle(
                existing.callId,
                initiatorId,
              );
              return {
                outcome: 'joined_huddle',
                state: joined.state,
                memberIds: joined.memberIds,
              };
            }
            throw new ConflictException(
              'A call is already active in this conversation',
            );
          }
        }

        await this.assertUserNotBusy(
          initiatorId,
          'You are already in another active call',
        );

        let directTargetUserId: string | null = null;
        if (conv.type === ConversationType.direct) {
          directTargetUserId =
            memberIds.find((id) => id !== initiatorId) ?? null;
          if (!directTargetUserId) {
            throw new BadRequestException('Cannot resolve call recipient');
          }
          if (
            await this.callRepo.isBlockedPair(initiatorId, directTargetUserId)
          ) {
            throw new ForbiddenException(
              'Cannot initiate call due to blocked user relationship',
            );
          }
        }

        const initiatorProfile = await this.callRepo.getParticipantProfile(
          initiatorId,
          callType === 'video',
        );
        const convName = await this.callRepo.resolveConversationName(
          conv.name,
          convType,
          directTargetUserId,
        );

        if (directTargetUserId) {
          const busyOutcome = await this.checkTargetBusyOutcome({
            targetUserId: directTargetUserId,
            conversationId,
            convName,
            convType,
            initiatorId,
            initiatorProfile,
            callType,
            memberIds,
          });
          if (busyOutcome) {
            return busyOutcome;
          }
        }

        const initialStatus: DomainCallStatus =
          mode === 'huddle' ? 'active' : 'ringing';
        const now = new Date();
        const created = await this.callRepo.createSession({
          conversationId,
          initiatorId,
          callType,
          mode,
          status: initialStatus,
          now,
        });

        const state: ActiveCallState = {
          callId: created.id,
          conversationId,
          conversationName: convName,
          conversationType: convType,
          initiatorId,
          callType,
          mode,
          status: initialStatus,
          startedAt: now.toISOString(),
          answeredAt: mode === 'huddle' ? now.toISOString() : null,
          participants: [initiatorProfile],
        };

        await Promise.all([
          this.stateStore.setSession(state),
          this.stateStore.setUserBusy(initiatorId, state.callId),
          this.stateStore.setConvActiveCall(conversationId, state.callId),
        ]);

        return {
          outcome: mode === 'huddle' ? 'joined_huddle' : 'ringing',
          state,
          memberIds,
        };
      },
    );
  }

  public async acceptCall(
    callId: string,
    userId: string,
  ): Promise<CallTransitionOutcome> {
    return this.stateStore.withSessionLock(callId, async () => {
      const state = await this.requireActiveState(callId);
      await this.chatService.verifyConversationAccess(
        state.conversationId,
        userId,
      );

      if (state.mode !== 'direct') {
        return this.joinHuddleUnlocked(callId, userId);
      }
      if (state.initiatorId === userId) {
        throw new BadRequestException('Initiator cannot accept own call');
      }
      if (!canTransitionCallStatus(state.status, 'active')) {
        throw new ConflictException(`Call is already ${state.status}`);
      }

      await this.assertUserNotBusy(
        userId,
        'You are already in another call',
        callId,
      );

      const now = new Date();
      const profile = await this.callRepo.getParticipantProfile(
        userId,
        state.callType === 'video',
      );
      await this.callRepo.markAccepted(callId, userId, now);

      const updated: ActiveCallState = {
        ...state,
        status: 'active',
        answeredAt: now.toISOString(),
        participants: upsertCallParticipant(state.participants, profile),
      };

      return this.persistActiveParticipantOutcome(updated, userId, callId);
    });
  }

  public async rejectCall(
    callId: string,
    userId: string,
    reason: 'declined' | 'busy' = 'declined',
  ): Promise<CallTransitionOutcome> {
    return this.stateStore.withSessionLock(callId, async () => {
      const state = await this.requireActiveState(callId);
      await this.chatService.verifyConversationAccess(
        state.conversationId,
        userId,
      );

      if (state.initiatorId === userId) {
        throw new BadRequestException('Initiator cannot reject own call');
      }

      if (state.status !== 'ringing') {
        throw new ConflictException(
          `Cannot reject call in ${state.status} state`,
        );
      }

      const nextStatus: DomainCallStatus =
        reason === 'busy' ? 'busy' : 'declined';
      return this.finalizeCall(state, nextStatus, reason);
    });
  }

  public async joinHuddle(
    callId: string,
    userId: string,
  ): Promise<CallTransitionOutcome> {
    return this.stateStore.withSessionLock(callId, () =>
      this.joinHuddleUnlocked(callId, userId),
    );
  }

  private async joinHuddleUnlocked(
    callId: string,
    userId: string,
  ): Promise<CallTransitionOutcome> {
    const state = await this.requireActiveState(callId);
    await this.chatService.verifyConversationAccess(
      state.conversationId,
      userId,
    );

    if (state.mode !== 'huddle' || state.status !== 'active') {
      throw new ConflictException('Huddle is no longer active');
    }

    const alreadyIn = state.participants.some((p) => p.userId === userId);
    if (
      !alreadyIn &&
      state.participants.length >= MAX_HUDDLE_MESH_PARTICIPANTS
    ) {
      throw new ConflictException(
        `Huddle participant limit (${MAX_HUDDLE_MESH_PARTICIPANTS}) reached`,
      );
    }

    await this.assertUserNotBusy(
      userId,
      'You are already in another call',
      callId,
    );

    const now = new Date();
    const profile = await this.callRepo.getParticipantProfile(
      userId,
      state.callType === 'video',
    );
    await this.callRepo.upsertParticipant(callId, userId, now);

    const updated: ActiveCallState = {
      ...state,
      participants: upsertCallParticipant(state.participants, profile),
    };

    return this.persistActiveParticipantOutcome(updated, userId, callId);
  }

  public async leaveOrEndCall(
    callId: string,
    userId: string,
    reason = 'hangup',
    forceEnd = false,
  ): Promise<CallTransitionOutcome> {
    return this.stateStore.withSessionLock(callId, async () => {
      const state = await this.stateStore.getSession(callId);
      if (!state || isTerminalCallStatus(state.status)) {
        await this.stateStore.clearUserBusy(userId, callId);
        throw new NotFoundException('Active call not found');
      }

      await this.chatService.verifyConversationAccess(
        state.conversationId,
        userId,
      );
      const now = new Date();

      await Promise.all([
        this.callRepo.markParticipantLeft(callId, userId, now),
        this.stateStore.clearUserBusy(userId, callId),
      ]);

      const remaining = state.participants.filter((p) => p.userId !== userId);
      const shouldEnd =
        forceEnd ||
        state.mode === 'direct' ||
        state.status === 'ringing' ||
        remaining.length === 0;

      if (shouldEnd) {
        const finalReason =
          state.status === 'ringing' && userId === state.initiatorId
            ? 'canceled'
            : reason;
        return this.finalizeCall(state, 'ended', finalReason);
      }

      const updated: ActiveCallState = { ...state, participants: remaining };
      await this.stateStore.setSession(updated);

      const memberIds = await this.chatService.getConversationMemberIds(
        state.conversationId,
      );
      return { state: updated, ended: false, memberIds };
    });
  }

  public async expireRingingCall(
    callId: string,
  ): Promise<CallTransitionOutcome | null> {
    return this.stateStore.withSessionLock(callId, async () => {
      const state = await this.stateStore.getSession(callId);
      if (!state || state.status !== 'ringing') {
        return null;
      }
      return this.finalizeCall(state, 'missed', 'timeout');
    });
  }

  public async updateParticipantMedia(
    callId: string,
    userId: string,
    patch: {
      micEnabled?: boolean;
      camEnabled?: boolean;
      screenSharing?: boolean;
    },
  ): Promise<ActiveCallState | null> {
    return this.stateStore.withSessionLock(callId, async () => {
      const state = await this.stateStore.getSession(callId);
      if (!state || isTerminalCallStatus(state.status)) {
        return null;
      }

      let changed = false;
      const participants = state.participants.map((p) => {
        if (p.userId !== userId) return p;
        changed = true;
        return {
          ...p,
          ...(typeof patch.micEnabled === 'boolean'
            ? { micEnabled: patch.micEnabled }
            : {}),
          ...(typeof patch.camEnabled === 'boolean'
            ? { camEnabled: patch.camEnabled }
            : {}),
          ...(typeof patch.screenSharing === 'boolean'
            ? { screenSharing: patch.screenSharing }
            : {}),
        };
      });

      if (!changed) return state;

      const updated: ActiveCallState = { ...state, participants };
      await this.stateStore.setSession(updated);
      return updated;
    });
  }

  public async getSession(callId: string): Promise<ActiveCallState | null> {
    return this.stateStore.getSession(callId);
  }

  public async getActiveCallsForUser(userId: string): Promise<{
    currentCall: ActiveCallState | null;
    huddles: ActiveCallState[];
  }> {
    const conversations = await this.chatService.getUserConversations(userId);
    const groupAndChannels = [
      ...conversations.groups,
      ...conversations.projectChannels,
    ];

    const busyCallId = await this.stateStore.getUserBusyCallId(userId);
    const currentCall = busyCallId
      ? await this.stateStore.getSession(busyCallId)
      : null;

    const activeCurrent =
      currentCall && !isTerminalCallStatus(currentCall.status)
        ? currentCall
        : null;

    const huddleIds = await Promise.all(
      groupAndChannels.map((conv) =>
        this.stateStore.getConvActiveCallId(conv.id),
      ),
    );
    const uniqueHuddleIds = Array.from(
      new Set(huddleIds.filter((id): id is string => Boolean(id))),
    );
    const huddleSessions = await Promise.all(
      uniqueHuddleIds.map((id) => this.stateStore.getSession(id)),
    );

    const huddles = huddleSessions.filter(
      (s): s is ActiveCallState =>
        s !== null && s.mode === 'huddle' && !isTerminalCallStatus(s.status),
    );

    return { currentCall: activeCurrent, huddles };
  }

  public async getCallHistory(
    conversationId: string,
    userId: string,
    limit = 20,
  ) {
    await this.chatService.verifyConversationAccess(conversationId, userId);
    return this.callRepo.getHistory(conversationId, limit);
  }

  private async persistActiveParticipantOutcome(
    updated: ActiveCallState,
    userId: string,
    callId: string,
  ): Promise<CallTransitionOutcome> {
    await Promise.all([
      this.stateStore.setSession(updated),
      this.stateStore.setUserBusy(userId, callId),
    ]);
    const memberIds = await this.chatService.getConversationMemberIds(
      updated.conversationId,
    );
    return { state: updated, ended: false, memberIds };
  }

  private async checkTargetBusyOutcome(params: {
    targetUserId: string;
    conversationId: string;
    convName: string;
    convType: DomainConversationType;
    initiatorId: string;
    initiatorProfile: CallParticipantProfile;
    callType: DomainCallType;
    memberIds: string[];
  }): Promise<InitiateCallOutcome | null> {
    const targetBusyCallId = await this.stateStore.getUserBusyCallId(
      params.targetUserId,
    );
    if (!targetBusyCallId) return null;

    const targetSession = await this.stateStore.getSession(targetBusyCallId);
    if (!targetSession || isTerminalCallStatus(targetSession.status)) {
      await this.stateStore.clearUserBusy(
        params.targetUserId,
        targetBusyCallId,
      );
      return null;
    }

    const now = new Date();
    const busyRecord = await this.callRepo.createBusyRecord({
      conversationId: params.conversationId,
      initiatorId: params.initiatorId,
      callType: params.callType,
      now,
    });

    const busyState: ActiveCallState = {
      callId: busyRecord.id,
      conversationId: params.conversationId,
      conversationName: params.convName,
      conversationType: params.convType,
      initiatorId: params.initiatorId,
      callType: params.callType,
      mode: 'direct',
      status: 'busy',
      startedAt: now.toISOString(),
      answeredAt: null,
      participants: [params.initiatorProfile],
    };

    const callLogMessage = await sendCallLogMessage(
      this.chatService,
      this.logger,
      busyState,
      0,
      'busy',
    );
    return {
      outcome: 'busy',
      state: busyState,
      memberIds: params.memberIds,
      callLogMessage,
    };
  }

  private async assertUserNotBusy(
    userId: string,
    message: string,
    allowedCallId?: string,
  ): Promise<void> {
    const busyCallId = await this.stateStore.getUserBusyCallId(userId);
    if (!busyCallId || busyCallId === allowedCallId) return;

    const busySession = await this.stateStore.getSession(busyCallId);
    if (busySession && !isTerminalCallStatus(busySession.status)) {
      throw new ConflictException(message);
    }
    await this.stateStore.clearUserBusy(userId, busyCallId);
  }

  private async finalizeCall(
    state: ActiveCallState,
    finalStatus: DomainCallStatus,
    endReason: string,
  ): Promise<CallTransitionOutcome> {
    const now = new Date();
    const durationSeconds = computeCallDurationSeconds(state.answeredAt, now);

    const [dbOutcome] = await Promise.all([
      this.callRepo.finalizeSession({
        callId: state.callId,
        status: finalStatus,
        endedAt: now,
        durationSeconds,
        endReason,
      }),
      this.stateStore.deleteSession(state.callId),
      this.stateStore.clearConvActiveCall(state.conversationId, state.callId),
      ...state.participants.map((p) =>
        this.stateStore.clearUserBusy(p.userId, state.callId),
      ),
    ]);

    const endedState: ActiveCallState = { ...state, status: finalStatus };
    const shouldEmitLog =
      !dbOutcome ||
      typeof dbOutcome !== 'object' ||
      !('count' in dbOutcome) ||
      dbOutcome.count > 0;
    const callLogMessage = shouldEmitLog
      ? await sendCallLogMessage(
          this.chatService,
          this.logger,
          endedState,
          durationSeconds,
          endReason,
        )
      : undefined;
    const memberIds = await this.chatService.getConversationMemberIds(
      state.conversationId,
    );
    return { state: endedState, ended: true, memberIds, callLogMessage };
  }

  private async requireActiveState(callId: string): Promise<ActiveCallState> {
    const state = await this.stateStore.getSession(callId);
    if (!state || isTerminalCallStatus(state.status)) {
      throw new NotFoundException('Call session not found or already ended');
    }
    return state;
  }
}

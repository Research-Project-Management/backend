import { Injectable } from '@nestjs/common';
import { CallService } from '@/modules/project/call/services/call.service';
import { ChatService } from '@/modules/project/chat/services/chat.service';
import type {
  CallMediaPatchInput,
  CallRealtimePort,
  RealtimeCallState,
  RealtimeCallTransitionOutcome,
  RealtimeCallType,
  RealtimeInitiateCallOutcome,
} from '../ports/call';

@Injectable()
export class CallInProcessAdapter implements CallRealtimePort {
  constructor(
    private readonly callService: CallService,
    private readonly chatService: ChatService,
  ) {}

  public async initiateCall(
    conversationId: string,
    initiatorId: string,
    callType: RealtimeCallType,
  ): Promise<RealtimeInitiateCallOutcome> {
    return this.callService.initiateCall(conversationId, initiatorId, callType);
  }

  public async acceptCall(
    callId: string,
    userId: string,
  ): Promise<RealtimeCallTransitionOutcome> {
    return this.callService.acceptCall(callId, userId);
  }

  public async rejectCall(
    callId: string,
    userId: string,
    reason?: 'declined' | 'busy',
  ): Promise<RealtimeCallTransitionOutcome> {
    return this.callService.rejectCall(callId, userId, reason);
  }

  public async joinHuddle(
    callId: string,
    userId: string,
  ): Promise<RealtimeCallTransitionOutcome> {
    return this.callService.joinHuddle(callId, userId);
  }

  public async leaveOrEndCall(
    callId: string,
    userId: string,
    reason?: string,
    forceEnd?: boolean,
  ): Promise<RealtimeCallTransitionOutcome> {
    return this.callService.leaveOrEndCall(callId, userId, reason, forceEnd);
  }

  public async expireRingingCall(
    callId: string,
  ): Promise<RealtimeCallTransitionOutcome | null> {
    return this.callService.expireRingingCall(callId);
  }

  public async updateParticipantMedia(
    callId: string,
    userId: string,
    patch: CallMediaPatchInput,
  ): Promise<RealtimeCallState | null> {
    return this.callService.updateParticipantMedia(callId, userId, patch);
  }

  public async getSession(callId: string): Promise<RealtimeCallState | null> {
    return this.callService.getSession(callId);
  }

  public async getConversationMemberIds(
    conversationId: string,
  ): Promise<string[]> {
    return this.chatService.getConversationMemberIds(conversationId);
  }
}

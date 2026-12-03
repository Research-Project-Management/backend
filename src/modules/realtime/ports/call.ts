export const CALL_REALTIME_PORT = Symbol('CALL_REALTIME_PORT');

export type RealtimeCallType = 'audio' | 'video';
export type RealtimeCallMode = 'direct' | 'huddle';
export type RealtimeCallStatus =
  'ringing' | 'active' | 'ended' | 'missed' | 'declined' | 'busy' | 'failed';

export interface RealtimeCallParticipant {
  userId: string;
  name: string;
  avatar: string | null;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  joinedAt: string;
}

export interface RealtimeCallState {
  callId: string;
  conversationId: string;
  conversationName: string;
  conversationType: 'direct' | 'group' | 'project_channel';
  initiatorId: string;
  callType: RealtimeCallType;
  mode: RealtimeCallMode;
  status: RealtimeCallStatus;
  startedAt: string;
  answeredAt: string | null;
  participants: RealtimeCallParticipant[];
}

export interface RealtimeInitiateCallOutcome {
  outcome: 'ringing' | 'joined_huddle' | 'busy';
  state: RealtimeCallState;
  memberIds: string[];
  callLogMessage?: unknown;
}

export interface RealtimeCallTransitionOutcome {
  state: RealtimeCallState;
  ended: boolean;
  memberIds: string[];
  callLogMessage?: unknown;
}

export interface CallMediaPatchInput {
  micEnabled?: boolean;
  camEnabled?: boolean;
  screenSharing?: boolean;
}

export interface CallRealtimePort {
  initiateCall(
    conversationId: string,
    initiatorId: string,
    callType: RealtimeCallType,
  ): Promise<RealtimeInitiateCallOutcome>;
  acceptCall(
    callId: string,
    userId: string,
  ): Promise<RealtimeCallTransitionOutcome>;
  rejectCall(
    callId: string,
    userId: string,
    reason?: 'declined' | 'busy',
  ): Promise<RealtimeCallTransitionOutcome>;
  joinHuddle(
    callId: string,
    userId: string,
  ): Promise<RealtimeCallTransitionOutcome>;
  leaveOrEndCall(
    callId: string,
    userId: string,
    reason?: string,
    forceEnd?: boolean,
  ): Promise<RealtimeCallTransitionOutcome>;
  expireRingingCall(
    callId: string,
  ): Promise<RealtimeCallTransitionOutcome | null>;
  updateParticipantMedia(
    callId: string,
    userId: string,
    patch: CallMediaPatchInput,
  ): Promise<RealtimeCallState | null>;
  getSession(callId: string): Promise<RealtimeCallState | null>;
  getConversationMemberIds(conversationId: string): Promise<string[]>;
}

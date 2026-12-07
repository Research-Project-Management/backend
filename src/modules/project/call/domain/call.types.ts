export type DomainCallType = 'audio' | 'video';

export type DomainCallMode = 'direct' | 'huddle';

export type DomainCallStatus =
  'ringing' | 'active' | 'ended' | 'missed' | 'declined' | 'busy' | 'failed';

export type DomainConversationType = 'direct' | 'group' | 'project_channel';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface CallParticipantProfile {
  userId: string;
  name: string;
  avatar: string | null;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
  joinedAt: string;
}

export interface ActiveCallState {
  callId: string;
  conversationId: string;
  conversationName: string;
  conversationType: DomainConversationType;
  initiatorId: string;
  callType: DomainCallType;
  mode: DomainCallMode;
  status: DomainCallStatus;
  startedAt: string;
  answeredAt: string | null;
  participants: CallParticipantProfile[];
}

export interface CallLogAttachment {
  type: 'call';
  callId: string;
  callType: DomainCallType;
  mode: DomainCallMode;
  status: DomainCallStatus;
  durationSeconds: number;
  endReason?: string;
}

export interface InitiateCallOutcome<TMessage = unknown> {
  outcome: 'ringing' | 'joined_huddle' | 'busy';
  state: ActiveCallState;
  memberIds: string[];
  callLogMessage?: TMessage;
}

export interface CallTransitionOutcome<TMessage = unknown> {
  state: ActiveCallState;
  ended: boolean;
  memberIds: string[];
  callLogMessage?: TMessage;
}

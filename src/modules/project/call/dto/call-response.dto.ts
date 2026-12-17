import { ApiProperty } from '@nestjs/swagger';

export class IceServerResponseDto {
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    description: 'STUN/TURN URL or list of URLs',
  })
  urls!: string | string[];

  @ApiProperty({ required: false })
  username?: string;

  @ApiProperty({ required: false })
  credential?: string;
}

export class IceServersResponseDto {
  @ApiProperty({ type: [IceServerResponseDto] })
  iceServers!: IceServerResponseDto[];

  @ApiProperty({ example: 3600 })
  ttlSeconds!: number;
}

export class CallParticipantProfileResponseDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty()
  micEnabled!: boolean;

  @ApiProperty()
  camEnabled!: boolean;

  @ApiProperty()
  screenSharing!: boolean;

  @ApiProperty({ description: 'ISO timestamp' })
  joinedAt!: string;
}

export class ActiveCallStateResponseDto {
  @ApiProperty()
  callId!: string;

  @ApiProperty()
  conversationId!: string;

  @ApiProperty()
  conversationName!: string;

  @ApiProperty({ enum: ['direct', 'group', 'project_channel'] })
  conversationType!: 'direct' | 'group' | 'project_channel';

  @ApiProperty()
  initiatorId!: string;

  @ApiProperty({ enum: ['audio', 'video'] })
  callType!: 'audio' | 'video';

  @ApiProperty({ enum: ['direct', 'huddle'] })
  mode!: 'direct' | 'huddle';

  @ApiProperty({
    enum: [
      'ringing',
      'active',
      'ended',
      'missed',
      'declined',
      'busy',
      'failed',
    ],
  })
  status!:
    'ringing' | 'active' | 'ended' | 'missed' | 'declined' | 'busy' | 'failed';

  @ApiProperty({ description: 'ISO timestamp' })
  startedAt!: string;

  @ApiProperty({ type: String, nullable: true, description: 'ISO timestamp' })
  answeredAt!: string | null;

  @ApiProperty({ type: [CallParticipantProfileResponseDto] })
  participants!: CallParticipantProfileResponseDto[];
}

export class ActiveCallsResponseDto {
  @ApiProperty({ type: ActiveCallStateResponseDto, nullable: true })
  currentCall!: ActiveCallStateResponseDto | null;

  @ApiProperty({ type: [ActiveCallStateResponseDto] })
  huddles!: ActiveCallStateResponseDto[];
}

export class CallUserProfileResponseDto {
  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;
}

export class CallUserSummaryResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: CallUserProfileResponseDto, nullable: true })
  profile!: CallUserProfileResponseDto | null;
}

export class CallHistoryParticipantResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  callId!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty({ type: Date })
  joinedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  leftAt!: Date | null;

  @ApiProperty({ type: CallUserSummaryResponseDto })
  user!: CallUserSummaryResponseDto;
}

export class CallHistoryItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  conversationId!: string;

  @ApiProperty()
  initiatorId!: string;

  @ApiProperty({ enum: ['audio', 'video'] })
  type!: string;

  @ApiProperty({ enum: ['direct', 'huddle'] })
  mode!: string;

  @ApiProperty({
    enum: [
      'ringing',
      'active',
      'ended',
      'missed',
      'declined',
      'busy',
      'failed',
    ],
  })
  status!: string;

  @ApiProperty({ type: Date })
  startedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  answeredAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  endedAt!: Date | null;

  @ApiProperty({ type: Number, nullable: true })
  durationSeconds!: number | null;

  @ApiProperty({ type: String, nullable: true })
  endReason!: string | null;

  @ApiProperty({ type: CallUserSummaryResponseDto })
  initiator!: CallUserSummaryResponseDto;

  @ApiProperty({ type: [CallHistoryParticipantResponseDto] })
  participants!: CallHistoryParticipantResponseDto[];
}

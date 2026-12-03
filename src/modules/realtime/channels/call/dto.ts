import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class InitiateCallWsDto {
  @IsUUID('all')
  @IsNotEmpty()
  conversationId!: string;

  @IsIn(['audio', 'video'])
  callType!: 'audio' | 'video';
}

export class CallIdWsDto {
  @IsUUID('all')
  @IsNotEmpty()
  callId!: string;
}

export class RejectCallWsDto {
  @IsUUID('all')
  @IsNotEmpty()
  callId!: string;

  @IsOptional()
  @IsIn(['declined', 'busy'])
  reason?: 'declined' | 'busy';
}

export class SignalPayloadWsDto {
  @IsOptional()
  @IsString()
  @MaxLength(65_536)
  sdp?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4_096)
  candidate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sdpMid?: string | null;

  @IsOptional()
  @IsInt()
  sdpMLineIndex?: number | null;

  @IsOptional()
  @IsIn(['camera', 'screen'])
  streamKind?: 'camera' | 'screen';
}

export class CallSignalWsDto {
  @IsUUID('all')
  @IsNotEmpty()
  callId!: string;

  @IsUUID('all')
  @IsNotEmpty()
  targetUserId!: string;

  @IsIn(['offer', 'answer', 'ice-candidate'])
  signalType!: 'offer' | 'answer' | 'ice-candidate';

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => SignalPayloadWsDto)
  payload!: SignalPayloadWsDto;
}

export class CallMediaStateWsDto {
  @IsUUID('all')
  @IsNotEmpty()
  callId!: string;

  @IsOptional()
  @IsBoolean()
  micEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  camEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  screenSharing?: boolean;
}

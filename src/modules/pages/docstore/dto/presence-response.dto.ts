import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class PresenceUserResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ required: false })
  userId?: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  color!: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  avatar?: string | null;

  @ApiProperty({ type: String, nullable: true })
  fileId!: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  projectId?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  cursor?: Record<string, unknown> | null;

  @ApiProperty({ description: 'Epoch milliseconds' })
  lastSeen!: number;

  @ApiProperty({ required: false })
  lastHeartbeat?: number;

  @ApiProperty({ required: false })
  transport?: string;
}

export class PresenceResponseDto {
  @ApiProperty({ type: [PresenceUserResponseDto] })
  activeUsers!: PresenceUserResponseDto[];

  @ApiProperty({ type: [PresenceUserResponseDto] })
  presence!: PresenceUserResponseDto[];

  @ApiProperty()
  realtimeAvailable!: boolean;
}

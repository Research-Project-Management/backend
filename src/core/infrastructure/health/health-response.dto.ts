import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class HealthLivenessResponseDto {
  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  timestamp!: string;
}

export class QueueRedisStatusDto {
  @ApiProperty()
  connected!: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  stats?: Record<string, unknown>;

  @ApiPropertyOptional({ type: String })
  error?: string;
}

export class QueueMetricsResponseDto {
  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  timestamp!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  dbPool!: Record<string, unknown> | null;

  @ApiProperty({ type: QueueRedisStatusDto })
  redis!: QueueRedisStatusDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  cache!: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  queues!: Record<string, unknown> | null;
}

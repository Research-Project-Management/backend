import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SyncVersionResponseDto {
  @ApiProperty({ example: '1042' })
  version!: string;

  @ApiProperty({ enum: ['project', 'personal'], example: 'personal' })
  spaceType!: 'personal' | 'project';

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;
}

export class SyncChangeRecordDto {
  @ApiProperty({ example: 'chg-uuid' })
  id!: string;

  @ApiProperty({ example: '1042' })
  seq!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'user-uuid' })
  userId!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'project-uuid',
  })
  projectId!: string | null;

  @ApiProperty({ example: 'item' })
  entityType!: string;

  @ApiProperty({ example: 'item-uuid' })
  entityId!: string;

  @ApiProperty({ example: 'update' })
  action!: string;

  @ApiProperty({ example: 3 })
  version!: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  data!: Record<string, unknown> | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class SyncChangesResponseDto {
  @ApiProperty({ example: '0' })
  since!: string;

  @ApiProperty({ example: 12 })
  count!: number;

  @ApiProperty({ example: true })
  compacted!: boolean;

  @ApiProperty({ example: false })
  hasMore!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, example: '1042' })
  nextCursor!: string | null;

  @ApiProperty({ type: [SyncChangeRecordDto] })
  changes!: SyncChangeRecordDto[];
}

export class SyncTombstoneRecordDto {
  @ApiProperty({ example: 'tomb-uuid' })
  id!: string;

  @ApiProperty({ example: '980' })
  seq!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'user-uuid' })
  userId!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'project-uuid',
  })
  projectId!: string | null;

  @ApiProperty({ example: 'item' })
  entityType!: string;

  @ApiProperty({ example: 'item-uuid' })
  entityId!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'user-uuid' })
  deletedById!: string | null;

  @ApiProperty({ type: Date })
  deletedAt!: Date;
}

export class SyncTombstonesResponseDto {
  @ApiProperty({ example: '0' })
  since!: string;

  @ApiProperty({ example: 2 })
  count!: number;

  @ApiProperty({ example: false })
  hasMore!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, example: '980' })
  nextCursor!: string | null;

  @ApiProperty({ type: [SyncTombstoneRecordDto] })
  tombstones!: SyncTombstoneRecordDto[];
}

export class SyncDiagnosticsOutboxDto {
  @ApiProperty({ example: 'worker-1' })
  workerId!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  metrics!: Record<string, unknown>;
}

export class SyncDiagnosticsResponseDto {
  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({ example: '2026-12-16T00:00:00.000Z' })
  timestamp!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  resilience!: Record<string, unknown>;

  @ApiProperty({ type: SyncDiagnosticsOutboxDto })
  outbox!: SyncDiagnosticsOutboxDto;
}

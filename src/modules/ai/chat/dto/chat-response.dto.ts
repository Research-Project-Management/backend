import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const OBJECT_ARRAY = {
  type: 'array',
  items: { type: 'object', additionalProperties: true },
} as const;

export class AiHealthResponseDto {
  @ApiProperty({ enum: ['ok', 'degraded'] })
  status!: 'ok' | 'degraded';
}

export class AiAgentInfoResponseDto {
  @ApiProperty()
  name!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: [String] })
  capabilities!: string[];

  @ApiProperty()
  timeout_seconds!: number;
}

export class AiAgentListResponseDto {
  @ApiProperty({ type: [AiAgentInfoResponseDto] })
  agents!: AiAgentInfoResponseDto[];
}

export class AiModelInfoResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  provider!: string;

  @ApiProperty({ enum: ['auto', 'fast', 'balanced', 'pro'] })
  tier!: 'auto' | 'fast' | 'balanced' | 'pro';

  @ApiProperty()
  context_window!: number;

  @ApiProperty()
  is_default!: boolean;
}

export class AiModelListResponseDto {
  @ApiProperty({ type: [AiModelInfoResponseDto] })
  models!: AiModelInfoResponseDto[];
}

export class ByokTestResponseDto {
  @ApiProperty()
  ok!: boolean;

  @ApiPropertyOptional({ example: 'byok_invalid_key' })
  code?: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional()
  latencyMs?: number;
}

export class ChatCitationResponseDto {
  @ApiPropertyOptional()
  index?: number;

  @ApiProperty()
  source_id!: string;

  @ApiPropertyOptional()
  evidence_id?: string;

  @ApiPropertyOptional()
  source_version?: string;

  @ApiPropertyOptional()
  locator?: string;

  @ApiPropertyOptional()
  evidence_type?: string;

  @ApiPropertyOptional()
  source_type?: string;

  @ApiPropertyOptional()
  title?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  url?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  page?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  snippet?: string | null;
}

export class ChatSourceResponseDto {
  @ApiPropertyOptional()
  index?: number;

  @ApiPropertyOptional()
  evidence_id?: string;

  @ApiPropertyOptional()
  source_version?: string;

  @ApiPropertyOptional()
  locator?: string;

  @ApiPropertyOptional()
  evidence_type?: string;

  @ApiPropertyOptional()
  source?: string;

  @ApiPropertyOptional()
  title?: string;

  @ApiPropertyOptional()
  snippet?: string;

  @ApiPropertyOptional()
  url?: string;

  @ApiPropertyOptional()
  authors?: string;

  @ApiPropertyOptional()
  year?: number;

  @ApiPropertyOptional()
  page?: number;
}

export class ChatExecuteResponseDto {
  @ApiProperty({ enum: ['assistant'] })
  role!: 'assistant';

  @ApiProperty()
  content!: string;

  @ApiProperty()
  route!: string;

  @ApiProperty({ enum: ['completed', 'interrupted'] })
  status!: 'completed' | 'interrupted';

  @ApiProperty({ type: [ChatSourceResponseDto] })
  sources!: ChatSourceResponseDto[];

  @ApiProperty({ type: [ChatCitationResponseDto] })
  citations!: ChatCitationResponseDto[];

  @ApiPropertyOptional({ ...OBJECT_ARRAY })
  widgets?: Record<string, unknown>[];

  @ApiProperty({ ...OBJECT_ARRAY })
  interrupts!: unknown[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  usage!: Record<string, unknown>;

  @ApiProperty()
  chatId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  trace_id!: string;
}

/** Raw engine response returned by `POST /ai/chat/resume/sync`. */
export class ChatResumeResponseDto {
  @ApiProperty()
  content!: string;

  @ApiProperty()
  route!: string;

  @ApiProperty({ enum: ['completed', 'interrupted'] })
  status!: 'completed' | 'interrupted';

  @ApiProperty({ type: [ChatCitationResponseDto] })
  citations!: ChatCitationResponseDto[];

  @ApiProperty({ type: [ChatSourceResponseDto] })
  sources!: ChatSourceResponseDto[];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  artifacts?: Record<string, unknown>;

  @ApiPropertyOptional({ ...OBJECT_ARRAY })
  widgets?: Record<string, unknown>[];

  @ApiProperty({ ...OBJECT_ARRAY })
  interrupts!: unknown[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  usage!: Record<string, unknown>;

  @ApiPropertyOptional()
  stateless?: boolean;

  @ApiProperty()
  trace_id!: string;
}

export class ThreadStateResponseDto {
  @ApiProperty()
  chat_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty()
  exists!: boolean;

  @ApiProperty({ enum: ['empty', 'idle', 'running', 'interrupted'] })
  status!: 'empty' | 'idle' | 'running' | 'interrupted';

  @ApiPropertyOptional({ type: String, nullable: true })
  active_run_id?: string | null;

  @ApiPropertyOptional()
  last_seq?: number;

  @ApiProperty()
  message_count!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  route?: string | null;

  @ApiProperty({ ...OBJECT_ARRAY })
  interrupts!: unknown[];
}

export class CancelThreadResponseDto {
  @ApiProperty()
  chatId!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ enum: ['cancelling'] })
  status!: 'cancelling';
}

export class RevertStepResultResponseDto {
  @ApiProperty()
  tool!: string;

  @ApiProperty()
  entity_id!: string;

  @ApiPropertyOptional()
  label?: string;

  @ApiProperty({ enum: ['reverted', 'already_gone', 'failed'] })
  status!: 'reverted' | 'already_gone' | 'failed';

  @ApiPropertyOptional()
  error?: string;
}

export class TurnRevertResponseDto {
  @ApiProperty()
  trace_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty()
  reverted_count!: number;

  @ApiProperty({ type: [RevertStepResultResponseDto] })
  results!: RevertStepResultResponseDto[];
}

export class CheckpointSummaryResponseDto {
  @ApiProperty()
  checkpoint_id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  parent_checkpoint_id?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  created_at?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  step?: number | null;

  @ApiProperty()
  message_count!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  route?: string | null;

  @ApiProperty()
  preview!: string;
}

export class ThreadCheckpointsResponseDto {
  @ApiProperty()
  chat_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty({ type: [CheckpointSummaryResponseDto] })
  checkpoints!: CheckpointSummaryResponseDto[];
}

export class ThreadRewindResponseDto {
  @ApiProperty()
  chat_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty()
  target_checkpoint_id!: string;

  @ApiProperty()
  new_checkpoint_id!: string;

  @ApiProperty()
  message_count!: number;

  @ApiProperty()
  reverted_count!: number;

  @ApiProperty({ type: [RevertStepResultResponseDto] })
  revert_results!: RevertStepResultResponseDto[];
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SlashCommandResponseDto {
  @ApiProperty()
  name!: string;

  @ApiProperty()
  usage!: string;

  @ApiProperty()
  description!: string;
}

export class SlashCommandListResponseDto {
  @ApiProperty({ type: [SlashCommandResponseDto] })
  commands!: SlashCommandResponseDto[];
}

export class MemoryEntryResponseDto {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  value!: string;

  @ApiPropertyOptional()
  updated_at?: string;
}

export class MemoryListResponseDto {
  @ApiProperty()
  space_id!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  space_type!: 'personal' | 'project';

  @ApiProperty({ type: [MemoryEntryResponseDto] })
  entries!: MemoryEntryResponseDto[];
}

export class MemoryDeleteResponseDto {
  @ApiProperty()
  deleted!: boolean;

  @ApiProperty()
  key!: string;
}

export class MemoryClearResponseDto {
  @ApiProperty()
  deleted_count!: number;
}

export class AuditMessageResponseDto {
  @ApiProperty()
  role!: string;

  @ApiProperty()
  content!: string;
}

export class ModelCallRecordResponseDto {
  @ApiProperty()
  trace_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty()
  role!: string;

  @ApiProperty({ type: [AuditMessageResponseDto] })
  messages!: AuditMessageResponseDto[];

  @ApiProperty()
  output_preview!: string;

  @ApiProperty()
  input_tokens!: number;

  @ApiProperty()
  output_tokens!: number;

  @ApiProperty()
  latency_ms!: number;

  @ApiProperty()
  ok!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  error?: string | null;

  @ApiProperty({ description: 'Unix timestamp' })
  ts!: number;
}

export class RunAcceptedResponseDto {
  @ApiProperty()
  run_id!: string;

  @ApiProperty()
  chat_id!: string;

  @ApiProperty()
  space_id!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  space_type!: 'personal' | 'project';

  @ApiProperty()
  trace_id!: string;

  @ApiProperty()
  status!: string;
}

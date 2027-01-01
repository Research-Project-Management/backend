import { Expose, Transform, Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

function NormalizeNull(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    value === null ? undefined : value,
  );
}

export function FromSnake(snakeKey: string): PropertyDecorator {
  const expose = Expose();
  const transform = Transform(
    ({ value, obj }: { value: unknown; obj: unknown }) => {
      const record =
        obj && typeof obj === 'object'
          ? (obj as Record<string, unknown>)
          : undefined;
      const resolved =
        value !== undefined && value !== null ? value : record?.[snakeKey];
      return resolved === null ? undefined : resolved;
    },
  );
  return (target, propertyKey) => {
    expose(target, propertyKey);
    transform(target, propertyKey);
  };
}

export class UpsertMemoryDto {
  @IsString()
  @IsNotEmpty()
  value!: string;
}

export class ClientTurnContextDto {
  @ApiPropertyOptional({ type: [Object] })
  @NormalizeNull()
  @IsArray()
  @IsOptional()
  attached_sources?: unknown[];

  @ApiPropertyOptional({ type: [Object] })
  @NormalizeNull()
  @IsArray()
  @IsOptional()
  images?: unknown[];

  @ApiPropertyOptional()
  @NormalizeNull()
  @IsString()
  @IsOptional()
  search_mode?: string;

  @ApiPropertyOptional({ type: [String] })
  @NormalizeNull()
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  source_types?: string[];

  @ApiPropertyOptional({ type: [String] })
  @NormalizeNull()
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  allowed_domains?: string[];

  @ApiPropertyOptional({ type: [String] })
  @NormalizeNull()
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  blocked_domains?: string[];

  @ApiPropertyOptional({ type: [String] })
  @NormalizeNull()
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  target_urls?: string[];

  @ApiPropertyOptional()
  @NormalizeNull()
  @IsString()
  @IsOptional()
  active_module?: string;

  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  @NormalizeNull()
  @Allow()
  @IsOptional()
  experiments?: Record<string, unknown>;

  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  @NormalizeNull()
  @Allow()
  @IsOptional()
  reader_context?: Record<string, unknown>;
}

export class QueryMessageDto {
  @ApiProperty({ enum: ['user', 'assistant', 'system'] })
  @IsIn(['user', 'assistant', 'system'])
  role!: 'user' | 'assistant' | 'system';

  @ApiProperty()
  @IsString()
  content!: string;

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @Allow()
  attachments?: unknown;

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @Allow()
  sources?: unknown;
}

export class QueryDto {
  @ApiPropertyOptional({ type: () => [QueryMessageDto] })
  @NormalizeNull()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QueryMessageDto)
  @IsOptional()
  messages?: QueryMessageDto[];

  @ApiPropertyOptional()
  @NormalizeNull()
  @IsString()
  @IsOptional()
  query?: string;

  @ApiProperty({
    description: 'Canonical Space.id, never a project id or alias',
  })
  @FromSnake('space_id')
  @IsString()
  @IsNotEmpty()
  spaceId!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  @FromSnake('space_type')
  @IsIn(['personal', 'project'])
  spaceType!: 'personal' | 'project';

  @ApiPropertyOptional()
  @FromSnake('chat_id')
  @IsString()
  @IsOptional()
  chatId?: string;

  @ApiPropertyOptional()
  @FromSnake('page_id')
  @IsString()
  @IsOptional()
  pageId?: string;

  @ApiPropertyOptional({ type: [String] })
  @FromSnake('document_ids')
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @FromSnake('web_search_sites')
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  webSearchSites?: string[];

  @ApiPropertyOptional()
  @NormalizeNull()
  @IsString()
  @IsOptional()
  filename?: string;

  @ApiPropertyOptional()
  @FromSnake('active_file_id')
  @IsString()
  @IsOptional()
  activeFileId?: string;

  @ApiPropertyOptional()
  @FromSnake('active_file_path')
  @IsString()
  @IsOptional()
  activeFilePath?: string;

  @ApiPropertyOptional()
  @FromSnake('file_content')
  @IsString()
  @IsOptional()
  fileContent?: string;

  @ApiPropertyOptional()
  @NormalizeNull()
  @IsString()
  @IsOptional()
  selection?: string;

  @ApiPropertyOptional()
  @FromSnake('cursor_context')
  @IsString()
  @IsOptional()
  cursorContext?: string;

  @ApiPropertyOptional()
  @FromSnake('cursor_line')
  @IsNumber()
  @IsOptional()
  cursorLine?: number;

  @ApiPropertyOptional()
  @FromSnake('cursor_column')
  @IsNumber()
  @IsOptional()
  cursorColumn?: number;

  @ApiPropertyOptional()
  @FromSnake('selection_start_line')
  @IsNumber()
  @IsOptional()
  selectionStartLine?: number;

  @ApiPropertyOptional()
  @FromSnake('selection_end_line')
  @IsNumber()
  @IsOptional()
  selectionEndLine?: number;

  @ApiPropertyOptional()
  @FromSnake('selection_start_column')
  @IsNumber()
  @IsOptional()
  selectionStartColumn?: number;

  @ApiPropertyOptional()
  @FromSnake('selection_end_column')
  @IsNumber()
  @IsOptional()
  selectionEndColumn?: number;

  @ApiPropertyOptional({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'object' } }],
  })
  @FromSnake('document_structure')
  @IsOptional()
  @Allow()
  documentStructure?: string | Record<string, unknown>[];

  @ApiPropertyOptional()
  @FromSnake('context_before')
  @IsString()
  @IsOptional()
  contextBefore?: string;

  @ApiPropertyOptional()
  @FromSnake('context_after')
  @IsString()
  @IsOptional()
  contextAfter?: string;

  @ApiPropertyOptional()
  @FromSnake('current_section')
  @IsString()
  @IsOptional()
  currentSection?: string;

  @ApiPropertyOptional()
  @FromSnake('current_environment')
  @IsString()
  @IsOptional()
  currentEnvironment?: string;

  @ApiPropertyOptional()
  @FromSnake('document_structure_summary')
  @IsString()
  @IsOptional()
  documentStructureSummary?: string;

  @ApiPropertyOptional({ oneOf: [{ type: 'string' }, { type: 'object' }] })
  @FromSnake('user_selection')
  @IsOptional()
  @Allow()
  userSelection?: string | Record<string, unknown>;

  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  @FromSnake('compile_errors')
  @IsOptional()
  @Allow()
  compileErrors?: unknown;

  @ApiPropertyOptional()
  @FromSnake('use_rag')
  @IsBoolean()
  @IsOptional()
  useRag?: boolean;

  @ApiPropertyOptional()
  @FromSnake('intent_hint')
  @IsString()
  @IsOptional()
  intentHint?: string;

  @ApiPropertyOptional()
  @FromSnake('grounding_required')
  @IsBoolean()
  @IsOptional()
  groundingRequired?: boolean;

  @ApiPropertyOptional({ enum: ['space', 'web', 'any'] })
  @FromSnake('evidence_scope')
  @IsIn(['space', 'web', 'any'])
  @IsOptional()
  evidenceScope?: 'space' | 'web' | 'any';

  @ApiPropertyOptional()
  @FromSnake('model_id')
  @IsString()
  @IsOptional()
  modelId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  ephemeral?: boolean;

  @ApiPropertyOptional({ type: () => ClientTurnContextDto })
  @NormalizeNull()
  @ValidateNested()
  @Type(() => ClientTurnContextDto)
  @IsOptional()
  context?: ClientTurnContextDto;
}

export class ResumeDto {
  @ApiProperty({ type: Object, additionalProperties: true })
  @IsDefined()
  @Allow()
  decision: unknown;

  @ApiProperty({
    description: 'Canonical Space.id, never a project id or alias',
  })
  @FromSnake('space_id')
  @IsString()
  @IsNotEmpty()
  spaceId!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  @FromSnake('space_type')
  @IsIn(['personal', 'project'])
  spaceType!: 'personal' | 'project';

  @ApiProperty()
  @FromSnake('chat_id')
  @IsString()
  @IsNotEmpty()
  chatId!: string;

  @ApiPropertyOptional()
  @FromSnake('page_id')
  @IsString()
  @IsOptional()
  pageId?: string;

  @ApiPropertyOptional({ type: [String] })
  @FromSnake('document_ids')
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];

  @ApiPropertyOptional()
  @FromSnake('model_id')
  @IsString()
  @IsOptional()
  modelId?: string;

  @ApiPropertyOptional()
  @FromSnake('grounding_required')
  @IsBoolean()
  @IsOptional()
  groundingRequired?: boolean;

  @ApiPropertyOptional({ enum: ['space', 'web', 'any'] })
  @FromSnake('evidence_scope')
  @IsIn(['space', 'web', 'any'])
  @IsOptional()
  evidenceScope?: 'space' | 'web' | 'any';
}

export class RevertTurnDto {
  @ApiPropertyOptional({ type: [String] })
  @FromSnake('entity_ids')
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  entityIds?: string[];
}

export class RewindThreadDto {
  @ApiProperty()
  @FromSnake('checkpoint_id')
  @IsString()
  @IsNotEmpty()
  checkpointId!: string;

  @ApiPropertyOptional({ type: [String] })
  @FromSnake('revert_trace_ids')
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  revertTraceIds?: string[];
}

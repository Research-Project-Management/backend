import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MessageRole } from '@prisma/client';

export class ChatMessageResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: MessageRole, enumName: 'MessageRole' })
  role!: MessageRole;

  @ApiProperty()
  content!: string;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Citation sources (assistant messages only)',
  })
  sources?: unknown;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Attachments (user messages only)',
  })
  attachments?: unknown;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    nullable: true,
  })
  widgets?: unknown;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Canonical response v3 (assistant messages)',
  })
  response?: unknown;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export class ChatSessionResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  spaceType!: 'personal' | 'project';

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  pageId!: string | null;

  @ApiProperty({ example: 4 })
  messageCount!: number;

  @ApiProperty()
  lastMessage!: string;

  @ApiProperty({ type: [String] })
  documentIds!: string[];

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({ type: [ChatMessageResponseDto] })
  messages!: ChatMessageResponseDto[];
}

export class ChatSessionListResponseDto {
  @ApiProperty({ type: [ChatSessionResponseDto] })
  chats!: ChatSessionResponseDto[];
}

export class ChatMessagesPageResponseDto {
  @ApiProperty({ type: [ChatMessageResponseDto] })
  messages!: ChatMessageResponseDto[];

  @ApiProperty({ example: 42 })
  total!: number;
}

export class PageChatResponseDto {
  @ApiProperty({ type: ChatSessionResponseDto, nullable: true })
  chat!: ChatSessionResponseDto | null;

  @ApiProperty({ type: [ChatMessageResponseDto] })
  messages!: ChatMessageResponseDto[];
}

export class ChatSuccessResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

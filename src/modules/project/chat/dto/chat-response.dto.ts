import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ConversationMemberRole,
  ConversationType,
  MessageType,
} from '@prisma/client';

export class ChatUserSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;
}

export class ChatConversationSummaryItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: ConversationType })
  type!: ConversationType;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  topic!: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiPropertyOptional({ type: String })
  projectName?: string;

  @ApiPropertyOptional({ type: String })
  projectIdentifier?: string;

  @ApiProperty()
  isDefault!: boolean;

  @ApiProperty({ type: ChatUserSummaryDto, nullable: true })
  otherUser!: ChatUserSummaryDto | null;

  @ApiProperty()
  memberCount!: number;

  @ApiProperty({ type: Date, nullable: true })
  lastMessageAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  lastMessageSnippet!: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastSenderName!: string | null;

  @ApiProperty()
  unreadCount!: number;

  @ApiProperty()
  isMuted!: boolean;

  @ApiProperty()
  isPinned!: boolean;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ChatConversationListResponseDto {
  @ApiProperty({ type: [ChatConversationSummaryItemDto] })
  directs!: ChatConversationSummaryItemDto[];

  @ApiProperty({ type: [ChatConversationSummaryItemDto] })
  groups!: ChatConversationSummaryItemDto[];

  @ApiProperty({ type: [ChatConversationSummaryItemDto] })
  projectChannels!: ChatConversationSummaryItemDto[];
}

export class ChatUserProfileNestedDto {
  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;
}

export class ChatMemberUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: ChatUserProfileNestedDto, nullable: true })
  profile!: ChatUserProfileNestedDto | null;
}

export class ChatConversationMemberDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  conversationId!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty({ enum: ConversationMemberRole })
  role!: ConversationMemberRole;

  @ApiProperty({ type: Date })
  joinedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  lastReadAt!: Date | null;

  @ApiProperty()
  isMuted!: boolean;

  @ApiProperty()
  isPinned!: boolean;

  @ApiPropertyOptional({ type: ChatMemberUserDto })
  user?: ChatMemberUserDto;
}

export class ChatConversationRecordResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: ConversationType })
  type!: ConversationType;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  topic!: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty()
  isDefault!: boolean;

  @ApiProperty({ type: String, nullable: true })
  createdById!: string | null;

  @ApiProperty({ type: Date, nullable: true })
  lastMessageAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  lastMessageSnippet!: string | null;

  @ApiProperty({ type: String, nullable: true })
  lastSenderName!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: [ChatConversationMemberDto] })
  members?: ChatConversationMemberDto[];
}

export class ChatReplySenderDto {
  @ApiProperty({ type: String, nullable: true })
  name!: string | null;
}

export class ChatMessageReplyDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  content!: string;

  @ApiPropertyOptional({ type: ChatReplySenderDto })
  sender?: ChatReplySenderDto;
}

export class ChatMessageSenderDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;

  @ApiPropertyOptional({ type: String })
  email?: string;
}

export class ChatMessageReactionDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty()
  emoji!: string;
}

export class ChatMessageResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  conversationId!: string;

  @ApiProperty()
  senderId!: string;

  @ApiProperty({ enum: MessageType })
  type!: string;

  @ApiProperty()
  content!: string;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  attachments?: unknown;

  @ApiPropertyOptional({ type: String, nullable: true })
  replyToId?: string | null;

  @ApiPropertyOptional({ type: ChatMessageReplyDto, nullable: true })
  replyTo?: ChatMessageReplyDto | null;

  @ApiProperty()
  isEdited!: boolean;

  @ApiProperty()
  isDeleted!: boolean;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiPropertyOptional({ type: ChatMessageSenderDto })
  sender?: ChatMessageSenderDto;

  @ApiPropertyOptional({ type: [ChatMessageReactionDto] })
  reactions?: ChatMessageReactionDto[];
}

export class ChatMessageListResponseDto {
  @ApiProperty({ type: [ChatMessageResponseDto] })
  messages!: ChatMessageResponseDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class ChatAttachmentPresignResponseDto {
  @ApiProperty()
  uploadUrl!: string;

  @ApiProperty()
  storageKey!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  maxSizeBytes!: number;

  @ApiProperty()
  expiresIn!: number;

  @ApiProperty({ enum: ['image', 'file'] })
  type!: 'image' | 'file';
}

export class ChatAttachmentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  storageKey!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty({ enum: ['image', 'file'] })
  type!: 'image' | 'file';

  @ApiPropertyOptional({ type: String })
  thumbnailUrl?: string;
}

export class ChatMarkReadResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  lastReadAt!: string;
}

export class ChatReactionRecordDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  messageId!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty()
  emoji!: string;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class ChatAddReactionResponseDto {
  @ApiProperty({ type: ChatReactionRecordDto })
  reaction!: ChatReactionRecordDto;

  @ApiProperty()
  conversationId!: string;
}

export class ChatRemoveReactionResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  conversationId!: string;
}

export class ProjectChannelSummaryResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: ConversationType })
  type!: ConversationType;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  topic!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  projectName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  projectIdentifier?: string | null;

  @ApiProperty()
  isDefault!: boolean;

  @ApiProperty()
  memberCount!: number;

  @ApiProperty()
  unreadCount!: number;

  @ApiProperty()
  isMuted!: boolean;

  @ApiProperty()
  isPinned!: boolean;

  @ApiProperty()
  updatedAt!: string;
}

export class UpdateProjectChannelResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: ConversationType })
  type!: ConversationType;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  topic!: string | null;

  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty()
  isDefault!: boolean;

  @ApiProperty()
  memberCount!: number;
}

export class DeleteProjectChannelResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

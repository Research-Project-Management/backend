import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CommentAuthorDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;
}

export class CommentReplyDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  content!: string;

  @ApiPropertyOptional({ type: CommentAuthorDto, nullable: true })
  author?: CommentAuthorDto | null;

  @ApiProperty()
  createdAt!: string;
}

export class CommentReactionDto {
  @ApiProperty()
  emoji!: string;

  @ApiProperty({ type: [String] })
  userIds!: string[];
}

export class WorkItemCommentItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  workItemId!: string;

  @ApiProperty()
  createdById!: string;

  @ApiProperty()
  authorId!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  isEdited!: boolean;

  @ApiPropertyOptional({ type: [CommentReactionDto], nullable: true })
  reactions?: CommentReactionDto[] | null;

  @ApiPropertyOptional({ type: [CommentReplyDto], nullable: true })
  replies?: CommentReplyDto[] | null;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    nullable: true,
  })
  attachments?: Record<string, unknown>[] | null;

  @ApiPropertyOptional({ type: CommentAuthorDto, nullable: true })
  author?: CommentAuthorDto | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class WorkItemCommentListResponseDto {
  @ApiProperty({ type: [WorkItemCommentItemDto] })
  comments!: WorkItemCommentItemDto[];
}

export class CommentDetailResponseDto {
  @ApiProperty({ type: WorkItemCommentItemDto })
  comment!: WorkItemCommentItemDto;
}

export class DeleteCommentResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

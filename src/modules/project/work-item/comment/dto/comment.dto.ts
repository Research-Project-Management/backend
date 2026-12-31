import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class WorkItemCreateCommentDto {
  @IsString()
  @IsNotEmpty({ message: 'Comment content is required' })
  content!: string;

  @IsString()
  @IsOptional()
  spaceId?: string;

  @IsOptional()
  attachments?: Record<string, unknown>[];
}

export class WorkItemUpdateCommentDto {
  @IsString()
  @IsOptional()
  content?: string;

  @IsString()
  @IsOptional()
  spaceId?: string;

  @IsOptional()
  attachments?: Record<string, unknown>[];
}

export class AddReplyDto {
  @IsString()
  @IsNotEmpty({ message: 'Reply content is required' })
  content!: string;

  @IsString()
  @IsOptional()
  spaceId?: string;
}

export class ReactCommentDto {
  @IsString()
  @IsNotEmpty({ message: 'Emoji is required' })
  emoji!: string;

  @IsString()
  @IsOptional()
  spaceId?: string;
}

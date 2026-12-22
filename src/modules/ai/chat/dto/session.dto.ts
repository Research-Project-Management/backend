import { Type } from 'class-transformer';
import {
  Allow,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

import { FromSnake } from './query.dto';

export class SessionMessageInputDto {
  @IsIn(['user'])
  role!: 'user';

  @IsString()
  content!: string;

  @IsOptional()
  @Allow()
  attachments?: unknown;

  @IsOptional()
  @Allow()
  selectionContext?: unknown;
}

export interface InternalSessionMessageInput {
  role: 'user' | 'assistant';
  content: string;
  attachments?: unknown;
  sources?: unknown;
  widgets?: unknown;
  response?: unknown;
  selectionContext?: unknown;
}

export interface InternalAppendMessagesInput {
  messages: InternalSessionMessageInput[];
  documentIds?: string[];
}

export class CreateSessionDto {
  @FromSnake('space_id')
  @IsString()
  @IsOptional()
  spaceId?: string;

  @IsString()
  @IsOptional()
  pageId?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionMessageInputDto)
  @IsOptional()
  messages?: SessionMessageInputDto[];
}

export class AppendMessagesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionMessageInputDto)
  messages!: SessionMessageInputDto[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];
}

export class RenameSessionDto {
  @IsString()
  @IsNotEmpty()
  title!: string;
}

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
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { FromSnake } from './query.dto';

export class SessionMessageInputDto {
  @ApiProperty({ enum: ['user'] })
  @IsIn(['user'])
  role!: 'user';

  @ApiProperty()
  @IsString()
  content!: string;

  @ApiPropertyOptional({ type: [Object] })
  @IsOptional()
  @Allow()
  attachments?: unknown;

  @ApiPropertyOptional({ type: Object, additionalProperties: true })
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
  @ApiPropertyOptional({ description: 'Canonical Space.id' })
  @FromSnake('space_id')
  @IsString()
  @IsOptional()
  spaceId?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  pageId?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  title?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];

  @ApiPropertyOptional({ type: () => [SessionMessageInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionMessageInputDto)
  @IsOptional()
  messages?: SessionMessageInputDto[];
}

export class AppendMessagesDto {
  @ApiProperty({ type: () => [SessionMessageInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SessionMessageInputDto)
  messages!: SessionMessageInputDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  documentIds?: string[];
}

export class RenameSessionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  title!: string;
}

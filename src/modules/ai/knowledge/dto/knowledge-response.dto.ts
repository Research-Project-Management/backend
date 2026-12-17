import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class KnowledgeDocumentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional()
  file_id?: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  chunk_count!: number;

  @ApiProperty({ type: [String] })
  tags!: string[];

  @ApiPropertyOptional()
  type?: string;

  @ApiPropertyOptional()
  created_at?: string;

  @ApiPropertyOptional()
  user_id?: string;

  @ApiPropertyOptional()
  status?: string;

  @ApiPropertyOptional()
  kb_indexed?: boolean;

  @ApiPropertyOptional({ enum: ['document', 'image'] })
  kind?: 'document' | 'image';
}

export class KnowledgeUploadResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  docId!: string;

  @ApiPropertyOptional()
  file_id?: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  chunk_count!: number;

  @ApiProperty()
  pages_parsed!: number;

  @ApiProperty()
  status!: string;

  @ApiPropertyOptional()
  kb_indexed?: boolean;

  @ApiPropertyOptional({ enum: ['document', 'image'] })
  kind?: 'document' | 'image';

  @ApiProperty()
  space_id!: string;
}

export class KnowledgeQuotaSummaryResponseDto {
  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ enum: ['personal', 'project'] })
  scope!: 'personal' | 'project';

  @ApiProperty()
  storageUsedBytes!: number;

  @ApiProperty()
  storageMaxBytes!: number;

  @ApiProperty()
  storageUsagePercent!: number;

  @ApiProperty()
  kbDocsUsed!: number;

  @ApiProperty()
  kbDocsMax!: number;

  @ApiProperty()
  kbChunksUsed!: number;

  @ApiProperty()
  kbChunksMax!: number;

  @ApiProperty()
  kbVectorRamUsedBytes!: number;

  @ApiProperty()
  kbVectorRamMaxBytes!: number;

  @ApiProperty()
  kbUsagePercent!: number;

  @ApiProperty()
  maxSingleUploadBytes!: number;

  @ApiProperty()
  maxChatSessionFiles!: number;

  @ApiProperty()
  maxActiveTurnFiles!: number;
}

export class KnowledgeDocumentContentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  text!: string;

  @ApiProperty()
  content!: string;

  @ApiPropertyOptional()
  title?: string;
}

export class KnowledgeDeleteResponseDto {
  @ApiProperty()
  deleted!: boolean;

  @ApiProperty()
  id!: string;
}

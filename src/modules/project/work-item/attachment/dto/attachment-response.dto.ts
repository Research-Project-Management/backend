import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EntityType } from '@prisma/client';
import { WorkItemResponseDto } from '@/modules/project/work-item/core/dto/work-item-response.dto';

export class EntityAttachmentRecordDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId!: string | null;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  url!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  storageKey!: string | null;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  mimeType!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  metadata!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  createdById!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class AttachPageItemDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String })
  pageId?: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  slug?: string | null;

  @ApiProperty()
  addedAt!: string;
}

export class AttachPaperItemDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String })
  paperId?: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  doi?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  citationKey?: string | null;

  @ApiProperty()
  addedAt!: string;
}

export class AttachFileItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  url!: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  size?: number | string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  type?: string | null;

  @ApiPropertyOptional({ type: String })
  createdAt?: string;

  @ApiProperty()
  uploadedAt!: string;
}

export class AttachLinkItemDto {
  @ApiPropertyOptional({ type: String })
  id?: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  addedAt!: string;
}

export class WorkItemAttachmentsCenterDto {
  @ApiProperty({ type: [AttachPageItemDto] })
  pages!: AttachPageItemDto[];

  @ApiProperty({ type: [AttachPaperItemDto] })
  papers!: AttachPaperItemDto[];

  @ApiProperty({ type: [AttachFileItemDto] })
  files!: AttachFileItemDto[];

  @ApiProperty({ type: [AttachLinkItemDto] })
  links!: AttachLinkItemDto[];
}

export class WorkItemAttachmentsListResponseDto {
  @ApiProperty()
  workItemId!: string;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: [EntityAttachmentRecordDto] })
  attachments!: EntityAttachmentRecordDto[];

  @ApiProperty({ type: WorkItemAttachmentsCenterDto })
  center!: WorkItemAttachmentsCenterDto;

  @ApiProperty({ type: [AttachPageItemDto] })
  pages!: AttachPageItemDto[];

  @ApiProperty({ type: [AttachPaperItemDto] })
  papers!: AttachPaperItemDto[];

  @ApiProperty({ type: [AttachFileItemDto] })
  files!: AttachFileItemDto[];

  @ApiProperty({ type: [AttachLinkItemDto] })
  links!: AttachLinkItemDto[];
}

export class UploadedFileSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  type!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  fileId!: string;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class UploadedAttachmentResponseDto extends EntityAttachmentRecordDto {
  @ApiPropertyOptional({ type: UploadedFileSummaryDto })
  file?: UploadedFileSummaryDto;
}

export class PresignedAttachmentResponseDto {
  @ApiProperty()
  signedUrl!: string;

  @ApiProperty()
  uploadUrl!: string;

  @ApiProperty()
  storageKey!: string;

  @ApiProperty()
  fileUrl!: string;

  @ApiProperty()
  publicUrl!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;
}

export class AttachmentMutationResponseDto {
  @ApiProperty({ example: 'Page attached successfully' })
  message!: string;

  @ApiProperty({ type: WorkItemResponseDto })
  workItem!: WorkItemResponseDto;

  @ApiPropertyOptional({ type: AttachPageItemDto })
  page?: AttachPageItemDto;

  @ApiPropertyOptional({ type: AttachPaperItemDto })
  paper?: AttachPaperItemDto;

  @ApiPropertyOptional({ type: AttachFileItemDto })
  file?: AttachFileItemDto;

  @ApiPropertyOptional({ type: AttachLinkItemDto })
  link?: AttachLinkItemDto;
}

export class DeleteAttachmentResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiPropertyOptional({ type: String })
  id?: string;
}

export class LinkedEntityWorkItemSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  stateId!: string;

  @ApiProperty()
  columnId!: string;

  @ApiProperty()
  priority!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class LinkedEntityWorkItemItemDto {
  @ApiProperty()
  linkId!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: LinkedEntityWorkItemSummaryDto })
  workItem!: LinkedEntityWorkItemSummaryDto;
}

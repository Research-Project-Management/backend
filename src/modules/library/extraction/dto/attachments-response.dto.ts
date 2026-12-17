import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AttachmentRevisionResponseDto {
  @ApiProperty({ example: 'rev-uuid' })
  id!: string;

  @ApiProperty({ example: 'att-uuid' })
  attachmentId!: string;

  @ApiProperty({ example: 1 })
  revisionNumber!: number;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'file-uuid' })
  fileId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  fileHash?: string | null;

  @ApiProperty({ example: 102400 })
  sizeBytes!: number;

  @ApiProperty({ example: '/api/v1/files/file-uuid/content' })
  url!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  comment?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  createdById?: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class AttachmentResponseDto {
  @ApiProperty({ example: 'att-uuid' })
  id!: string;

  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({
    enum: ['imported_file', 'imported_url', 'linked_url', 'linked_file'],
    example: 'imported_file',
  })
  linkMode!: string;

  @ApiProperty({
    enum: [
      'primary_pdf',
      'supplementary',
      'dataset',
      'slides',
      'code',
      'figure',
      'snapshot',
      'other',
      'preview',
    ],
    example: 'primary_pdf',
  })
  attachmentType!: string;

  @ApiProperty({ example: 'paper.pdf' })
  filename!: string;

  @ApiProperty({ example: '/api/v1/files/file-uuid/content' })
  url!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  fileHash?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'file-uuid' })
  fileId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  storageKey?: string | null;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: 1048576 })
  size!: number;

  @ApiPropertyOptional({ example: 1048576 })
  fileSize?: number;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 14 })
  pageCount?: number | null;

  @ApiProperty({
    enum: [
      'PENDING',
      'PROCESSING',
      'READY',
      'COMPLETED',
      'FAILED',
      'FAILED_RETRYABLE',
      'FAILED_FINAL',
    ],
    example: 'READY',
  })
  extractionStatus!: string;

  @ApiProperty({ example: 1 })
  extractionAttempts!: number;

  @ApiPropertyOptional({ type: Date, nullable: true })
  extractionStartedAt?: Date | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  extractionCompletedAt?: Date | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  extractionLastError?: string | null;

  @ApiProperty({ example: false })
  isPrimary!: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  metadata?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  createdById?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  deletedById?: string | null;

  @ApiProperty({ example: 1 })
  version!: number;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  deletedAt?: Date | null;

  @ApiPropertyOptional({ type: [AttachmentRevisionResponseDto] })
  revisions?: AttachmentRevisionResponseDto[];
}

export class AttachmentListResponseDto {
  @ApiProperty({ type: [AttachmentResponseDto] })
  attachments!: AttachmentResponseDto[];

  @ApiProperty({ example: 2 })
  total!: number;
}

export class SingleAttachmentResponseDto {
  @ApiProperty({ type: AttachmentResponseDto })
  attachment!: AttachmentResponseDto;
}

export class ReExtractAttachmentResponseDto {
  @ApiProperty({ example: 'PENDING' })
  status!: string;

  @ApiProperty({ example: 'att-uuid' })
  attachmentId!: string;

  @ApiProperty({ example: 'Re-extraction job queued successfully' })
  message!: string;
}

export class AttachmentSuccessResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class RenameAttachmentResponseDto {
  @ApiProperty({ type: AttachmentResponseDto })
  attachment!: AttachmentResponseDto;

  @ApiProperty({ example: 'old_name.pdf' })
  oldFilename!: string;

  @ApiProperty({ example: 'Smith_2024_Paper.pdf' })
  newFilename!: string;
}

export class BatchRenameAttachmentEntryDto {
  @ApiProperty({ example: 'att-uuid' })
  attachmentId!: string;

  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({ example: 'old_name.pdf' })
  oldFilename!: string;

  @ApiProperty({ example: 'Smith_2024_Paper.pdf' })
  newFilename!: string;
}

export class BatchRenameAttachmentsResponseDto {
  @ApiProperty({ example: 3 })
  renamedCount!: number;

  @ApiProperty({ type: [BatchRenameAttachmentEntryDto] })
  results!: BatchRenameAttachmentEntryDto[];
}

export class SnapshotMetadataResponseDto {
  @ApiProperty({ example: 'Research Article Title' })
  title!: string;

  @ApiPropertyOptional({ example: 'Jane Doe' })
  byline?: string;

  @ApiPropertyOptional()
  excerpt?: string;

  @ApiPropertyOptional({ example: 'Nature' })
  siteName?: string;

  @ApiPropertyOptional({ example: '2026-12-16T00:00:00.000Z' })
  capturedAt?: string;

  @ApiProperty()
  textContent!: string;

  @ApiProperty()
  htmlContent!: string;

  @ApiProperty({ example: 45210 })
  sizeBytes!: number;

  @ApiProperty({ example: 'sha256-hex' })
  checksum!: string;
}

export class CaptureWebSnapshotResponseDto {
  @ApiProperty({ type: AttachmentResponseDto })
  attachment!: AttachmentResponseDto;

  @ApiProperty({ type: SnapshotMetadataResponseDto })
  snapshot!: SnapshotMetadataResponseDto;
}

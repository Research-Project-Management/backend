import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class FileUploadResultResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() fileId!: string;
  @ApiProperty() blobId!: string;
  @ApiProperty() filename!: string;
  @ApiProperty({ type: Number }) size!: number;
  @ApiProperty() mimeType!: string;
  @ApiProperty() url!: string;
}

export class FileCompleteResultResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() fileId!: string;
  @ApiProperty() blobId!: string;
  @ApiProperty() url!: string;
  @ApiProperty() filename!: string;
  @ApiProperty({ type: Number }) size!: number;
  @ApiProperty() mimeType!: string;
}

export class PublicAssetUploadResponseDto {
  @ApiProperty() key!: string;
  @ApiProperty() url!: string;
  @ApiProperty() mimeType!: string;
  @ApiProperty({ type: Number }) size!: number;
}

export class FilePresignResponseDto {
  @ApiProperty() uploadUrl!: string;
  @ApiProperty() storageKey!: string;
  @ApiProperty() fileUuid!: string;
  @ApiProperty({ type: Number }) expiresIn!: number;
  @ApiProperty() deduplicated!: boolean;
  @ApiPropertyOptional({ type: String }) fileId?: string;
  @ApiPropertyOptional({ type: String }) url?: string;
  @ApiPropertyOptional({ type: String }) filename?: string;
  @ApiPropertyOptional({ type: Number }) size?: number;
  @ApiPropertyOptional({ type: String }) mimeType?: string;
}

export class FileMultipartInitiateResponseDto {
  @ApiProperty() sessionId!: string;
  @ApiProperty() uploadId!: string;
  @ApiProperty({ type: Number }) partSize!: number;
  @ApiProperty({ type: Number }) totalParts!: number;
  @ApiProperty() deduplicated!: boolean;
  @ApiPropertyOptional({ type: String }) fileId?: string;
  @ApiPropertyOptional({ type: String }) url?: string;
  @ApiPropertyOptional({ type: String }) filename?: string;
  @ApiPropertyOptional({ type: Number }) size?: number;
}

export class FileMultipartPartUrlResponseDto {
  @ApiProperty({ type: Number }) partNumber!: number;
  @ApiProperty() uploadUrl!: string;
}

export class FileMultipartPartUrlsResponseDto {
  @ApiProperty({ type: () => [FileMultipartPartUrlResponseDto] })
  parts!: FileMultipartPartUrlResponseDto[];
}

export class FileMultipartAbortResponseDto {
  @ApiProperty() aborted!: boolean;
  @ApiProperty() success!: boolean;
}

export class FileQuotaResponseDto {
  @ApiProperty({ type: Number }) usedBytes!: number;
  @ApiProperty({ type: Number }) maxBytes!: number;
  @ApiProperty({ type: Number }) remainingBytes!: number;
  @ApiProperty({ type: Number }) usagePercent!: number;
  @ApiProperty({ enum: ['personal', 'project'] })
  scope!: 'personal' | 'project';
  @ApiProperty() spaceId!: string;
}

export class FileDownloadUrlResponseDto {
  @ApiProperty() url!: string;
  @ApiProperty({ type: Number }) expiresIn!: number;
}

export class LocalUploadOkResponseDto {
  @ApiProperty() ok!: boolean;
}

export class LocalUploadPartResponseDto {
  @ApiProperty({ type: Number }) partNumber!: number;
  @ApiProperty() eTag!: string;
}

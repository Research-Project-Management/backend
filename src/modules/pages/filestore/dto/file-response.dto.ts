/**
 * modules/pages/filestore/dto/file-response.dto.ts
 */

import { ApiProperty } from '@nestjs/swagger';
import { PageBinaryAsset } from '../domain/file.entity';

export class PageBinaryAssetResponseDto {
  @ApiProperty({ type: String })
  id!: string;
  @ApiProperty({ type: String })
  projectId!: string;
  @ApiProperty({ type: String })
  spaceId!: string;
  @ApiProperty({ type: String, nullable: true })
  pageId!: string | null;
  @ApiProperty({ type: String })
  name!: string;
  @ApiProperty({ type: String })
  filename!: string;
  @ApiProperty({ type: String })
  mimeType!: string;
  @ApiProperty({ type: Number })
  sizeBytes!: number;
  @ApiProperty({ type: String })
  hash!: string;
  @ApiProperty({ type: String })
  storageKey!: string;
  @ApiProperty({ type: String })
  bucketName!: string;
  @ApiProperty({ type: Number })
  rev!: number;
  @ApiProperty({ type: String })
  createdAt!: string;
  @ApiProperty({ type: String })
  updatedAt!: string;

  public static fromEntity(
    entity: PageBinaryAsset,
  ): PageBinaryAssetResponseDto {
    const dto = new PageBinaryAssetResponseDto();
    dto.id = entity.id;
    dto.projectId = entity.projectId;
    dto.spaceId = entity.projectId;
    dto.pageId = entity.pageId ?? null;
    dto.name = entity.name;
    dto.filename = entity.name;
    dto.mimeType = entity.mimeType;
    dto.sizeBytes = entity.sizeBytes;
    dto.hash = entity.hash.getValue();
    dto.storageKey = entity.storageKey.getValue();
    dto.bucketName = entity.bucketName;
    dto.rev = entity.rev;
    dto.createdAt = entity.createdAt.toISOString();
    dto.updatedAt = entity.updatedAt.toISOString();
    return dto;
  }
}

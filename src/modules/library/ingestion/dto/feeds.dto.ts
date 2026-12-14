import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

import {
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';

function parseOptionalFeedBoolean({
  obj,
  key,
  value,
}: {
  obj?: unknown;
  key?: string;
  value: unknown;
}): boolean | undefined {
  const raw = isRecord(obj) && key && key in obj ? obj[key] : value;
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'boolean') return raw;
  const str = toSafeString(raw).trim().toLowerCase();
  if (str === 'true' || str === '1') return true;
  if (str === 'false' || str === '0') return false;
  return undefined;
}

export class SubscribeFeedDto {
  @IsString()
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  customTitle?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupReadAfter?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupUnreadAfter?: number;
}

export class UpdateFeedSubDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  customTitle?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupReadAfter?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  cleanupUnreadAfter?: number;

  @IsOptional()
  @IsString()
  url?: string;
}

export class MarkItemReadDto {
  @IsOptional()
  @Transform(parseOptionalFeedBoolean)
  @IsBoolean()
  isRead?: boolean;
}

export class FeedItemsQueryDto {
  @IsOptional()
  @IsIn(['read', 'unread', 'all'])
  readStatus?: 'read' | 'unread' | 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(parseOptionalFeedBoolean)
  @IsBoolean()
  forceRefresh?: boolean;

  @IsOptional()
  @IsString()
  spaceId?: string;
}

export class MarkAllReadDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  itemIds!: string[];
}

export class ImportOpmlDto {
  @IsString()
  @MaxLength(500000)
  opmlXml!: string;
}

export class FetchAcademicFeedDto {
  @IsNotEmpty()
  @IsUrl(
    { require_protocol: true, protocols: ['http', 'https'] },
    { message: 'Valid HTTP or HTTPS URL is required' },
  )
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @Transform(parseOptionalFeedBoolean)
  @IsBoolean()
  forceRefresh?: boolean;
}

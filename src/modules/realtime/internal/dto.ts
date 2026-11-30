import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { ExternalTextOverwriteReason } from '@/modules/pages/core/ports/live-collaboration.port';

export const EXTERNAL_TEXT_OVERWRITE_REASONS: readonly ExternalTextOverwriteReason[] =
  [
    'history-restore',
    'template-hydration',
    'git-sync',
    'integration-sync',
    'rest-force',
  ];

export class FlushDocsInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  docIds?: string[];
}

export class ExternalTextSyncPolicyDto {
  @IsIn(['rebase', 'overwrite'])
  mode!: 'rebase' | 'overwrite';

  @ValidateIf((o: ExternalTextSyncPolicyDto) => o.mode === 'rebase')
  @IsString()
  baseText?: string;

  @ValidateIf((o: ExternalTextSyncPolicyDto) => o.mode === 'overwrite')
  @IsIn(EXTERNAL_TEXT_OVERWRITE_REASONS)
  reason?: ExternalTextOverwriteReason;
}

export class ApplyExternalTextInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  docId!: string;

  @IsString()
  text!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => ExternalTextSyncPolicyDto)
  policy!: ExternalTextSyncPolicyDto;
}

export class ResolveRelativeRangeInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  docId!: string;

  @IsString()
  @IsNotEmpty()
  anchorStartBase64!: string;

  @IsOptional()
  @IsString()
  anchorEndBase64?: string;

  @IsOptional()
  @IsString()
  targetText?: string;
}

export class ResolveRelativeRangeBatchItemInternalDto {
  @IsString()
  @IsNotEmpty()
  id!: string;

  @IsString()
  @IsNotEmpty()
  startAnchorBase64!: string;

  @IsOptional()
  @IsString()
  endAnchorBase64?: string;
}

export class ResolveRelativeRangesBatchInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  docId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ResolveRelativeRangeBatchItemInternalDto)
  items!: ResolveRelativeRangeBatchItemInternalDto[];

  @IsOptional()
  @IsString()
  targetText?: string;
}

export class EvictDocInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsString()
  @IsNotEmpty()
  docId!: string;
}

export class PresenceQueryInternalDto {
  @IsString()
  @IsNotEmpty()
  projectId!: string;

  @IsOptional()
  @IsString()
  docId?: string;
}

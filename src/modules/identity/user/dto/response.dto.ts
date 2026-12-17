import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AuthProvider } from '@prisma/client';
import { UserSummaryResponseDto } from '../../auth/dto/response.dto';
import type { UserEntityType } from './search.dto';

export class UserProfileEnvelopeResponseDto {
  @ApiProperty({ type: UserSummaryResponseDto })
  user!: UserSummaryResponseDto;
}

export class UserSettingsDataDto {
  @ApiProperty({ example: 'system' })
  theme!: string;

  @ApiProperty({ example: 'en' })
  locale!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  editorConfig!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  preferences!: Record<string, unknown>;
}

export class UserSettingsResponseDto {
  @ApiProperty({ type: UserSettingsDataDto })
  settings!: UserSettingsDataDto;
}

export class UpdateUserSettingsResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: UserSettingsDataDto })
  settings!: UserSettingsDataDto;

  @ApiProperty({ example: 'Settings updated successfully' })
  message!: string;
}

export class UserStatsDataDto {
  @ApiProperty({ example: 0 })
  projectsCount!: number;

  @ApiProperty({ example: 0 })
  filesCount!: number;

  @ApiProperty({ example: 0 })
  storageUsedBytes!: number;

  @ApiProperty({ example: 1073741824 })
  storageQuotaBytes!: number;

  @ApiProperty({ example: '0 B' })
  storageUsedFormatted!: string;

  @ApiProperty({ example: 0 })
  stickiesCount!: number;

  @ApiProperty({ example: 0 })
  workItemsCount!: number;

  @ApiProperty({ example: 'free' })
  plan!: string;
}

export class UserStatsResponseDto {
  @ApiProperty({ type: UserStatsDataDto })
  stats!: UserStatsDataDto;
}

export class UserSearchResultItemDto {
  @ApiProperty({
    enum: ['project', 'work_item', 'paper', 'page', 'file', 'folder', 'sticky'],
    example: 'project',
  })
  type!: UserEntityType;

  @ApiProperty({ example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33' })
  id!: string;

  @ApiProperty({ example: 'Deep Learning for NLP' })
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'NLP-101' })
  identifier?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'd0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44',
  })
  projectId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'NLP Research Group',
  })
  projectName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'folder' })
  icon?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '#3B82F6' })
  color?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'application/pdf',
  })
  mimeType?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 1048576 })
  size?: number | null;

  @ApiProperty({ type: Date, example: '2026-09-12T00:00:00.000Z' })
  updatedAt!: Date;
}

export class LinkedIdentityDto {
  @ApiProperty({ example: 'acc_123456' })
  id!: string;

  @ApiProperty({ example: 'usr_123456' })
  userId!: string;

  @ApiProperty({ enum: AuthProvider, example: AuthProvider.google })
  provider!: AuthProvider;

  @ApiProperty({ example: '108291829182918' })
  providerSubjectId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'researcher@flux.ac.uk',
  })
  email!: string | null;
}

export class UserIdentitiesResponseDto {
  @ApiProperty({ type: [LinkedIdentityDto] })
  identities!: LinkedIdentityDto[];
}

export class UnlinkIdentityResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 'Account disconnected from google' })
  message!: string;
}

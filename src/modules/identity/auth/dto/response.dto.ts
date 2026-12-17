import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserStatus } from '@prisma/client';

export class UserSummaryResponseDto {
  @ApiProperty({
    description: 'User unique identifier',
    example: 'usr_123456789',
  })
  id!: string;

  @ApiPropertyOptional({
    description: 'User email address',
    example: 'researcher@flux.ac.uk',
    type: String,
    nullable: true,
  })
  email?: string | null;

  @ApiProperty({ description: 'User display name', example: 'Dr. Alan Turing' })
  name!: string;

  @ApiPropertyOptional({
    description: 'User avatar URL',
    example: 'https://cdn.flux.ai/avatars/user.png',
    type: String,
    nullable: true,
  })
  avatar?: string | null;

  @ApiProperty({
    description: 'User account status',
    enum: UserStatus,
    example: 'active',
  })
  status!: UserStatus;

  @ApiPropertyOptional({
    description: 'Email verification status (derived)',
    example: true,
  })
  isVerified?: boolean;

  @ApiPropertyOptional({ description: 'User creation timestamp' })
  createdAt?: Date;

  @ApiPropertyOptional({ description: 'User last updated timestamp' })
  updatedAt?: Date;
}

export class AuthnResponseDto {
  @ApiProperty({
    description: 'Authenticated user profile',
    type: UserSummaryResponseDto,
  })
  user!: UserSummaryResponseDto;

  @ApiProperty({
    description: 'Signed JWT Access Token (Short-lived)',
    example: 'eyJhbGciOiJIUzI1Ni...',
  })
  accessToken!: string;

  @ApiProperty({
    description: 'Signed JWT Refresh Token (Long-lived)',
    example: 'eyJhbGciOiJIUzI1Ni...',
  })
  refreshToken!: string;
}

export class TokenRefreshResponseDto {
  @ApiProperty({
    description: 'Signed JWT Access Token',
    example: 'eyJhbGciOiJIUzI1Ni...',
  })
  accessToken!: string;

  @ApiProperty({
    description: 'New signed JWT Refresh Token',
    example: 'eyJhbGciOiJIUzI1Ni...',
  })
  refreshToken!: string;

  @ApiPropertyOptional({
    description: 'Authenticated user profile',
    type: UserSummaryResponseDto,
  })
  user?: UserSummaryResponseDto | null;
}

export class MessageResponseDto {
  @ApiProperty({
    description: 'Status message',
    example: 'Operation completed successfully',
  })
  message!: string;
}

export class SessionSummaryResponseDto {
  @ApiProperty({ description: 'Session ID' })
  id!: string;

  @ApiProperty({ description: 'User ID' })
  userId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  familyId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  parentId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  userAgent!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  ipAddress!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  deviceType!: string | null;

  @ApiPropertyOptional({ type: Date, nullable: true })
  lastUsedAt!: Date | null;

  @ApiProperty({ type: Date })
  expiresAt!: Date;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ description: 'Whether the session has been revoked' })
  isRevoked!: boolean;
}

export class RevokedSessionsResponseDto {
  @ApiProperty({
    description: 'Number of sessions revoked',
    example: 2,
  })
  revokedCount!: number;
}

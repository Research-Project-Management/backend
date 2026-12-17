import { ApiProperty } from '@nestjs/swagger';

export class GitTokenViewResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  label!: string;

  @ApiProperty({ type: String })
  prefix!: string;

  @ApiProperty({ type: String })
  createdAt!: string;

  @ApiProperty({ type: String })
  expiresAt!: string;

  @ApiProperty({ type: String, nullable: true })
  lastUsedAt!: string | null;
}

export class GitTokenCreatedResponseDto extends GitTokenViewResponseDto {
  @ApiProperty({ type: String, description: 'Plaintext token, shown once.' })
  token!: string;
}

export class GitRepoInfoResponseDto {
  @ApiProperty({ type: Boolean })
  enabled!: boolean;

  @ApiProperty({ type: String })
  repoId!: string;

  @ApiProperty({ type: String })
  cloneUrl!: string;

  @ApiProperty({ type: String })
  branch!: string;

  @ApiProperty({ type: String })
  username!: string;

  @ApiProperty({ type: Boolean })
  canPush!: boolean;

  @ApiProperty({ type: Number })
  maxTokens!: number;

  @ApiProperty({ type: () => [GitTokenViewResponseDto] })
  tokens!: GitTokenViewResponseDto[];
}

export class GitTokenRevokeResponseDto {
  @ApiProperty({ type: Boolean })
  success!: boolean;
}

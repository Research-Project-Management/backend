import { ApiProperty } from '@nestjs/swagger';

export class ProjectUpdateAuthorDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  avatar!: string | null;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl!: string | null;
}

export class ProjectUpdateResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty()
  createdById!: string;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty({ type: ProjectUpdateAuthorDto })
  author!: ProjectUpdateAuthorDto;
}

export class DeleteProjectUpdateResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

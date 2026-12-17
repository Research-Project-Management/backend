import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role } from '@prisma/client';

export class MemberUserSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar!: string | null;
}

export class ProjectMemberItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty({ enum: Role })
  role!: Role;

  @ApiProperty({ type: Date })
  joinedAt!: Date;

  @ApiProperty({ type: MemberUserSummaryDto })
  user!: MemberUserSummaryDto;
}

export class ProjectMemberListResponseDto {
  @ApiProperty({ type: [ProjectMemberItemDto] })
  members!: ProjectMemberItemDto[];

  @ApiProperty({ example: 1 })
  total!: number;

  @ApiPropertyOptional({ example: 1 })
  page?: number;

  @ApiPropertyOptional({ example: 50 })
  limit?: number;
}

export class ProjectMemberDetailResponseDto {
  @ApiProperty({ type: ProjectMemberItemDto })
  member!: ProjectMemberItemDto;
}

export class ProjectMemberMutationResponseDto {
  @ApiProperty({ example: 'Project member added successfully' })
  message!: string;

  @ApiProperty({ type: ProjectMemberItemDto })
  member!: ProjectMemberItemDto;
}

export class BulkAddProjectMembersResponseDto {
  @ApiProperty({ example: 2 })
  addedCount!: number;

  @ApiProperty({ example: 0 })
  skippedCount!: number;

  @ApiProperty({ type: [ProjectMemberItemDto] })
  members!: ProjectMemberItemDto[];
}

export class MemberMessageResponseDto {
  @ApiProperty({ example: 'Project member removed successfully' })
  message!: string;
}

export class TransferOwnershipResponseDto {
  @ApiProperty({ example: 'Project ownership transferred successfully' })
  message!: string;

  @ApiProperty({ type: ProjectMemberItemDto })
  previousOwner!: ProjectMemberItemDto;

  @ApiProperty({ type: ProjectMemberItemDto })
  newOwner!: ProjectMemberItemDto;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InvitationStatus, Role } from '@prisma/client';

export class InvitationProjectSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ description: 'Canonical Space identifier for this project.' })
  spaceId!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty()
  isActive!: boolean;

  @ApiProperty()
  isArchived!: boolean;

  @ApiPropertyOptional({ type: Date, nullable: true })
  deletedAt!: Date | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  settings?: Record<string, unknown> | null;
}

export class InvitationInviterDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email!: string | null;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar!: string | null;
}

export class ProjectInvitationItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ enum: Role })
  role!: Role;

  @ApiProperty({ enum: InvitationStatus })
  status!: InvitationStatus;

  @ApiProperty()
  invitedById!: string;

  @ApiProperty({ type: Date })
  expiresAt!: Date;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  acceptedAt?: Date | null;

  @ApiPropertyOptional({ type: InvitationProjectSummaryDto, nullable: true })
  project?: InvitationProjectSummaryDto | null;

  @ApiPropertyOptional({ type: InvitationInviterDto, nullable: true })
  inviter?: InvitationInviterDto | null;
}

export class AcceptOrJoinInvitationResponseDto {
  @ApiProperty({ example: 'Successfully joined project' })
  message!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty({
    description: 'Canonical Space identifier for the joined project.',
  })
  spaceId!: string;

  @ApiPropertyOptional({ type: InvitationProjectSummaryDto, nullable: true })
  project?: InvitationProjectSummaryDto | null;
}

export class InvitationMessageResponseDto {
  @ApiProperty({ example: 'Invitation declined' })
  message!: string;
}

export class CreateInvitationResponseDto {
  @ApiProperty({ example: 'Invitation created' })
  message!: string;

  @ApiProperty({ type: ProjectInvitationItemDto })
  invitation!: ProjectInvitationItemDto;

  @ApiProperty()
  token!: string;
}

export class LinkSharingResponseDto {
  @ApiProperty({ example: true })
  enabled!: boolean;

  @ApiProperty()
  editToken!: string;

  @ApiProperty()
  readOnlyToken!: string;
}

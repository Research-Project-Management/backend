import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EntityType } from '@prisma/client';
import { RecentItemResponse } from './activity.dto';

export { RecentItemResponse };

export class ActivityEventActorDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  email!: string | null;

  @ApiPropertyOptional({ type: String })
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;
}

export class ActivitySpaceProjectDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;
}

export class ActivityEventSpaceDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: ActivitySpaceProjectDto, nullable: true })
  project!: ActivitySpaceProjectDto | null;
}

export class ActivityEventItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiProperty()
  verb!: string;

  @ApiProperty({ type: String, nullable: true })
  field!: string | null;

  @ApiProperty({ type: String, nullable: true })
  oldValue!: string | null;

  @ApiProperty({ type: String, nullable: true })
  newValue!: string | null;

  @ApiProperty({ type: String, nullable: true })
  oldIdentifier!: string | null;

  @ApiProperty({ type: String, nullable: true })
  newIdentifier!: string | null;

  @ApiProperty()
  actorId!: string;

  @ApiProperty({ type: String, nullable: true })
  spaceId!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: ActivityEventActorDto, nullable: true })
  actor!: ActivityEventActorDto | null;

  @ApiPropertyOptional({ type: ActivityEventSpaceDto, nullable: true })
  space?: ActivityEventSpaceDto | null;
}

export class ProjectActivityFeedResponseDto {
  @ApiProperty({ type: [ActivityEventItemResponseDto] })
  items!: ActivityEventItemResponseDto[];

  @ApiProperty({ example: 42 })
  total!: number;

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 25 })
  limit!: number;

  @ApiProperty({ example: 2 })
  totalPages!: number;
}

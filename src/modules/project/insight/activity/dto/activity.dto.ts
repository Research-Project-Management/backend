import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EntityType } from '@prisma/client';

export class RecentItemProjectDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  name?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier?: string | null;
}

export class RecentItemResponse {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String })
  type?: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiPropertyOptional({ type: RecentItemProjectDto, nullable: true })
  project?: RecentItemProjectDto | null;

  @ApiProperty({ type: Date })
  lastInteractedAt!: Date;

  @ApiPropertyOptional({ type: Date })
  updatedAt?: Date;
}

export class ActivityFeedActorDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  email!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;
}

export class ActivityFeedProjectDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;
}

export class ActivityFeedItemResponse {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiProperty()
  verb!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  field?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  oldValue?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  newValue?: string | null;

  @ApiProperty()
  actorId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId?: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiPropertyOptional({ type: ActivityFeedActorDto, nullable: true })
  actor?: ActivityFeedActorDto | null;

  @ApiPropertyOptional({ type: ActivityFeedProjectDto, nullable: true })
  project?: ActivityFeedProjectDto | null;
}

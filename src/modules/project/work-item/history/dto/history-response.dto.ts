import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EntityType } from '@prisma/client';

export class WorkItemActivityActorDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatar?: string | null;
}

export class WorkItemActivityEventDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: EntityType })
  entityType!: EntityType;

  @ApiProperty()
  entityId!: string;

  @ApiProperty()
  verb!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  field!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  oldValue!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  newValue!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  oldIdentifier!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  newIdentifier!: string | null;

  @ApiProperty()
  actorId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  spaceId!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: WorkItemActivityActorDto })
  actor!: WorkItemActivityActorDto;

  @ApiProperty({ type: WorkItemActivityActorDto })
  user!: WorkItemActivityActorDto;

  @ApiProperty()
  message!: string;
}

export class WorkItemActivityListResponseDto {
  @ApiProperty()
  workItemId!: string;

  @ApiProperty({ example: 10 })
  total!: number;

  @ApiProperty({ type: [WorkItemActivityEventDto] })
  activities!: WorkItemActivityEventDto[];
}

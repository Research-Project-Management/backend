import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class WorkItemStateDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '#94a3b8' })
  color!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  icon!: string | null;

  @ApiProperty({
    enum: ['backlog', 'unstarted', 'started', 'completed', 'cancelled'],
    example: 'backlog',
  })
  group!: string;

  @ApiProperty({ example: 0 })
  sequence!: number;

  @ApiProperty({ example: false })
  isDefault!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class WorkItemStateListResponseDto {
  @ApiProperty({ type: [WorkItemStateDto] })
  states!: WorkItemStateDto[];

  @ApiProperty({ type: [WorkItemStateDto] })
  columns!: WorkItemStateDto[];
}

export class WorkItemStateMutationResponseDto {
  @ApiProperty({ type: WorkItemStateDto })
  state!: WorkItemStateDto;

  @ApiProperty({ type: [WorkItemStateDto] })
  states!: WorkItemStateDto[];

  @ApiProperty({ type: [WorkItemStateDto] })
  columns!: WorkItemStateDto[];
}

export class DeleteWorkItemStateResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  deletedId!: string;

  @ApiProperty({ type: [WorkItemStateDto] })
  states!: WorkItemStateDto[];

  @ApiProperty({ type: [WorkItemStateDto] })
  columns!: WorkItemStateDto[];

  @ApiPropertyOptional({ type: String })
  migratedTo?: string;
}

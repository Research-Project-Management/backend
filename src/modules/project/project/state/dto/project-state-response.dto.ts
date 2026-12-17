import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProjectState } from '@prisma/client';

export class DefaultProjectStateTemplateDto {
  @ApiProperty({ example: 'Ideation' })
  name!: string;

  @ApiProperty({ example: 'Formulating research ideas' })
  description!: string;

  @ApiProperty({ example: '#64748b' })
  color!: string;

  @ApiProperty({
    enum: ['conception', 'execution', 'review', 'completed', 'suspended'],
    example: 'conception',
  })
  group!: string;

  @ApiProperty({ example: 0 })
  sequence!: number;

  @ApiProperty({ example: true })
  isDefault!: boolean;
}

export class ProjectStateItemResponseDto {
  @ApiProperty({ example: '01957c91-2345-7890-abcd-ef0123456789' })
  id!: string;

  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  projectId!: string;

  @ApiProperty({ example: 'Ideation' })
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ example: '#64748b' })
  color!: string;

  @ApiProperty({ example: 'conception' })
  group!: string;

  @ApiProperty({ example: 0 })
  sequence!: number;

  @ApiProperty({ example: true })
  isDefault!: boolean;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class DeleteProjectStateResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: '01957c91-2345-7890-abcd-ef0123456789' })
  deletedId!: string;

  @ApiProperty({ example: 'State deleted successfully' })
  message!: string;
}

export class ProjectCurrentStateResponseDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  projectId!: string;

  @ApiProperty({
    example: '01957c91-2345-7890-abcd-ef0123456789',
  })
  stateId!: string;

  @ApiProperty({
    type: ProjectStateItemResponseDto,
    description: 'Current active project lifecycle state details',
  })
  state!: ProjectState;

  @ApiProperty({
    example: 'Active Experimentation',
  })
  stateLabel!: string;
}

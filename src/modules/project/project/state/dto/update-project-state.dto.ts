import { IsNotEmpty, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateProjectStateDto {
  @ApiProperty({
    description: 'Target lifecycle state ID of the project',
    example: '01957c91-2345-7890-abcd-ef0123456789',
  })
  @IsUUID('all', { message: 'stateId must be a valid UUID' })
  @IsNotEmpty()
  stateId!: string;
}

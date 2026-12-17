import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateProjectUpdateDto {
  @ApiProperty({
    description: 'Project progress, blockers, or milestone notes',
    example:
      'The dataset validation protocol is ready for the next experiment run.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message!: string;
}

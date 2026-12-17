import { ApiProperty } from '@nestjs/swagger';

export class LearnWordResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ example: 'hyperparameter' })
  word!: string;
}

export class UnlearnWordResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty()
  removed!: boolean;

  @ApiProperty({ example: 'hyperparameter' })
  word!: string;
}

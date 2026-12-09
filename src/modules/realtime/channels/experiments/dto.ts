import { IsNotEmpty, IsString } from 'class-validator';

export class ExperimentSpaceRoomWsDto {
  @IsString()
  @IsNotEmpty()
  spaceId!: string;
}

export class ExperimentRunRoomWsDto {
  @IsString()
  @IsNotEmpty()
  spaceId!: string;

  @IsString()
  @IsNotEmpty()
  runId!: string;
}

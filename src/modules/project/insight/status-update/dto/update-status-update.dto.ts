import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateProjectUpdateDto {
  @ApiPropertyOptional({
    description: 'Summary of progress, blockers, or milestone notes',
  })
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  message?: string;
}

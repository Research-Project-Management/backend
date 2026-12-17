import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';

export class UpdateProjectCloseoutDto {
  @ApiProperty({ description: 'Final project summary' })
  @IsString()
  summary!: string;

  @ApiProperty({ description: 'Research outcomes and conclusions' })
  @IsString()
  outcomes!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  deliverables?: string[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  complete?: boolean;
}

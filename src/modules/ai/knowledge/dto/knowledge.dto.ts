import { IsArray, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { FromSnake } from '../../chat/dto/query.dto';

export class GetKnowledgeBulkDto {
  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  ids?: string[];

  @ApiPropertyOptional({ description: 'Canonical Space.id' })
  @FromSnake('space_id')
  @IsString()
  @IsOptional()
  spaceId?: string;
}

import {
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsUUID,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { CreateProjectDto } from './create.dto';

/**
 * DTO for updating an existing research project.
 */
export class UpdateProjectDto extends PartialType(CreateProjectDto) {
  @ApiPropertyOptional({
    description:
      'Whether the project is active (false when soft-deleted or archived)',
    example: true,
  })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Whether the project is archived (frozen/hidden)',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  isArchived?: boolean;

  @ApiPropertyOptional({
    description: 'Whether the current user has favorited this project',
    example: true,
  })
  @IsBoolean()
  @IsOptional()
  isFavorite?: boolean;

  @ApiPropertyOptional({
    description: 'Custom settings object for project behavior',
    example: { defaultAssigneeId: null, parallelCycles: false },
  })
  @IsObject()
  @IsOptional()
  settings?: Record<string, unknown>;
}

export class ToggleFavoriteDto {
  @ApiPropertyOptional({
    description: 'Explicit favorite state; omit to toggle current state',
  })
  @IsBoolean()
  @IsOptional()
  isFavorite?: boolean;
}

export class SetProjectLeadDto {
  @ApiProperty({
    description: 'Existing project member assigned as the research lead',
  })
  @IsUUID('all')
  leadUserId!: string;
}

export class AssignProjectLabelsDto {
  @ApiPropertyOptional({
    description: 'Label UUIDs to assign to this project',
    type: [String],
  })
  @IsArray()
  @IsUUID('all', { each: true })
  labelIds!: string[];
}

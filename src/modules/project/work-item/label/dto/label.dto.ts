import {
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SpaceLabel } from '@prisma/client';

export type Label = SpaceLabel & {
  projectId?: string | null;
};

export interface LabelWithChildren extends Label {
  children?: Label[];
  parent?: Label | null;
}

export interface ReorderLabelItem {
  id: string;
  sortOrder: number;
}

// ── Project-Scoped DTOs ───────────────────────────────────────────────────────

export class CreateProjectLabelDto {
  @ApiProperty({
    description: 'Label name (unique within project)',
    example: 'Bug',
  })
  @IsString()
  @IsNotEmpty({ message: 'Label name is required' })
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({
    description: 'Hex color code (e.g. #ef4444)',
    example: '#ef4444',
  })
  @IsString()
  @IsOptional()
  @Matches(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/, {
    message: 'Color must be a valid hex color code (e.g. #ef4444 or #f00)',
  })
  color?: string;

  @ApiPropertyOptional({
    description: 'Description / guidelines for using this label',
  })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: 'Parent label UUID for hierarchical sub-labels',
  })
  @IsUUID()
  @IsOptional()
  parentId?: string;

  @ApiPropertyOptional({
    description: 'Display sort order rank',
    example: 10000,
  })
  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  @ApiPropertyOptional({
    description: 'Label subsystem scope (e.g. work_item, library, page)',
    example: 'work_item',
  })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  type?: string;
}

export class UpdateProjectLabelDto {
  @ApiPropertyOptional({
    description: 'Updated label name',
    example: 'Critical Bug',
  })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    description:
      'Updated label subsystem scope (e.g. work_item, library, page)',
    example: 'work_item',
  })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  type?: string;

  @ApiPropertyOptional({
    description: 'Updated hex color code',
    example: '#dc2626',
  })
  @IsString()
  @IsOptional()
  @Matches(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/, {
    message: 'Color must be a valid hex color code (e.g. #ef4444)',
  })
  color?: string;

  @ApiPropertyOptional({ description: 'Updated description' })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({
    description: 'Parent label UUID or null to detach hierarchy',
  })
  @IsOptional()
  @IsUUID('all')
  parentId?: string | null;

  @ApiPropertyOptional({ description: 'Updated sort order' })
  @IsNumber()
  @IsOptional()
  sortOrder?: number;
}

export class ReorderLabelItemDto {
  @ApiProperty({ description: 'Label UUID' })
  @IsUUID()
  id!: string;

  @ApiProperty({ description: 'New sort order' })
  @IsNumber()
  sortOrder!: number;
}

export class ReorderLabelsDto {
  @ApiProperty({
    type: [ReorderLabelItemDto],
    description: 'List of label IDs and their new sort orders',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReorderLabelItemDto)
  labels!: ReorderLabelItemDto[];
}

// ── Workspace-Level Label DTOs ───────────────────────────────────────────────

export class QueryLabelDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  type?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  projectId?: string;
}

export class CreateLabelDto extends CreateProjectLabelDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  type?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  projectId?: string;
}

export class UpdateLabelDto extends UpdateProjectLabelDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  type?: string;
}

export class ImportLabelRowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsOptional()
  @Matches(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/)
  color?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  type?: string;
}

export class ImportLabelsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportLabelRowDto)
  labels!: ImportLabelRowDto[];
}

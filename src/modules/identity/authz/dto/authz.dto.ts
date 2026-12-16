import { IsEnum, IsNotEmpty, IsOptional, IsUUID } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Permission } from '../domain/permission.enum';
import { Role } from '../domain/role.enum';
import { PermissionOverrideMap } from '../types/authz.types';

/**
 * Request payload to verify user permissions or roles in a project.
 */
export class CheckAccessDto {
  @ApiProperty({
    description: 'Target Project UUID',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsUUID()
  @IsNotEmpty()
  projectId!: string;

  @ApiPropertyOptional({
    enum: Permission,
    description: 'Specific domain permission to verify',
    example: Permission.DOCUMENT_UPDATE,
  })
  @IsEnum(Permission)
  @IsOptional()
  permission?: Permission;

  @ApiPropertyOptional({
    enum: Role,
    description: 'Minimum role hierarchy requirement',
    example: Role.CONTRIBUTOR,
  })
  @IsEnum(Role)
  @IsOptional()
  minRole?: Role;
}

/**
 * Project Member Access & Permissions Response payload.
 */
export class MemberAccessResponseDto {
  @ApiProperty({ enum: Role, description: 'User role in project' })
  role!: Role;

  @ApiProperty({ description: 'Hierarchy level number', example: 40 })
  level!: number;

  @ApiProperty({ description: 'Human-readable role label' })
  label!: string;

  @ApiProperty({ description: 'Role responsibility description' })
  description!: string;

  @ApiProperty({
    description: 'Configured granular permission overrides for this member',
    example: { 'document:delete': false, 'library:export': true },
  })
  overrides!: PermissionOverrideMap;

  @ApiProperty({
    type: [String],
    description:
      'Array of effective permissions (Role Baseline + Overrides combined)',
  })
  effectivePermissions!: readonly Permission[];
}

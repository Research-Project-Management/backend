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

/**
 * Result of a project access check.
 */
export class AccessCheckResultDto {
  @ApiProperty({ description: 'Whether the requested access is allowed' })
  allowed!: boolean;

  @ApiProperty({
    enum: Role,
    nullable: true,
    description: 'Role of the user in the project, null when not a member',
  })
  role!: Role | null;

  @ApiPropertyOptional({ description: 'Reason the access was denied' })
  reason?: string;

  @ApiPropertyOptional({
    enum: Permission,
    description: 'Permission the member lacks',
  })
  missingPermission?: Permission;

  @ApiPropertyOptional({
    description: 'Configured permission overrides (when allowed)',
    type: 'object',
    additionalProperties: { type: 'boolean' },
  })
  overrides?: PermissionOverrideMap;

  @ApiPropertyOptional({
    type: [String],
    enum: Permission,
    description: 'Effective permissions (when allowed)',
  })
  effectivePermissions?: readonly Permission[];
}

/**
 * Baseline role permission matrix.
 */
export class PermissionMatrixResponseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: {
      type: 'object',
      required: ['label', 'description'],
      properties: {
        label: { type: 'string' },
        description: { type: 'string' },
      },
    },
    description: 'Role label/description keyed by role',
  })
  roles!: Record<Role, { label: string; description: string }>;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    description: 'Hierarchy level keyed by role',
  })
  hierarchy!: Record<Role, number>;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
    description: 'Baseline permissions keyed by role',
  })
  permissions!: Record<Role, readonly Permission[]>;
}

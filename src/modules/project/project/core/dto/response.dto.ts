import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProjectPriority, ProjectState } from '@prisma/client';

/**
 * DTO representing minimal project user (Lead / Creator / Member).
 */
export class ProjectUserSummaryDto {
  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  id!: string;

  @ApiProperty({ example: 'Marie Curie' })
  name!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'marie@curie.org',
  })
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://example.com/avatar.png',
  })
  avatar?: string | null;
}

/**
 * DTO representing a project label.
 */
export class ProjectLabelSummaryDto {
  @ApiProperty({ example: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22' })
  id!: string;

  @ApiProperty({ example: 'Infrastructure' })
  name!: string;

  @ApiProperty({ example: '#3B82F6' })
  color!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Platform infra',
  })
  description?: string | null;
}

/**
 * DTO representing a member inside a project response.
 */
export class ProjectMemberSummaryDto {
  @ApiProperty({ example: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33' })
  id!: string;

  @ApiProperty({ example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' })
  userId!: string;

  @ApiProperty({
    example: 'owner',
    enum: ['owner', 'coordinator', 'contributor', 'reviewer'],
  })
  role!: string;

  @ApiProperty({ type: String, example: '2026-09-12T00:00:00.000Z' })
  joinedAt!: Date | string;

  @ApiProperty({ type: ProjectUserSummaryDto })
  user!: ProjectUserSummaryDto;
}

export class ProjectStateSummaryDto {
  @ApiProperty({ example: '01957c91-2345-7890-abcd-ef0123456789' })
  id!: string;

  @ApiProperty({ example: 'p0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44' })
  projectId!: string;

  @ApiProperty({ example: 'Ideation' })
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ example: '#64748b' })
  color!: string;

  @ApiProperty({ example: 'conception' })
  group!: string;

  @ApiProperty({ example: 0 })
  sequence!: number;

  @ApiProperty({ example: true })
  isDefault!: boolean;
}

/**
 * DTO representing server-authoritative granular project permissions.
 */
export class ProjectPermissionsDto {
  @ApiProperty({ isArray: true, example: ['project:read', 'work_item:read'] })
  allowedPermissions!: string[];

  @ApiProperty({ example: true })
  canEdit!: boolean;

  @ApiProperty({ example: true })
  canDelete!: boolean;

  @ApiProperty({ example: true })
  canArchive!: boolean;

  @ApiProperty({ example: true })
  canManageMembers!: boolean;

  @ApiProperty({ example: true })
  canLeave!: boolean;
}

/**
 * DTO representing a project in API responses.
 */
export class ProjectResponseDto {
  @ApiProperty({ example: 'p0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44' })
  id!: string;

  @ApiProperty({
    example: 's0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44',
    description:
      'Canonical Space identifier used by all space-scoped resources and AI.',
  })
  spaceId!: string;

  @ApiProperty({ example: 'Deep Learning for Genome Analysis' })
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'DLGA' })
  identifier?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '🧬' })
  avatar?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://example.com/cover.png',
  })
  coverImage?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Investigating transformer architectures.',
  })
  description?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'HCMUT — AI & Systems Lab',
  })
  institution?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: '01957c91-2345-7890-abcd-ef0123456789',
    nullable: true,
  })
  stateId?: string | null;

  @ApiPropertyOptional({ type: ProjectStateSummaryDto, nullable: true })
  state?: ProjectState | null;

  @ApiProperty({ enum: ProjectPriority, example: ProjectPriority.high })
  priority!: ProjectPriority;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-10-01',
  })
  startDate?: Date | string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-12-31',
  })
  targetDate?: Date | string | null;

  @ApiProperty({ example: true })
  isActive!: boolean;

  @ApiProperty({ example: false })
  isArchived!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  archivedAt?: Date | string | null;

  @ApiPropertyOptional({ example: false })
  isFavorite?: boolean;

  @ApiProperty({
    type: [String],
    example: [
      'overview',
      'analytics',
      'work-items',
      'milestones',
      'pages',
      'chat',
    ],
  })
  modules!: string[];

  @ApiPropertyOptional({ type: [ProjectLabelSummaryDto] })
  labels?: ProjectLabelSummaryDto[];

  @ApiPropertyOptional({ type: [ProjectMemberSummaryDto] })
  members?: ProjectMemberSummaryDto[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: {},
  })
  settings?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'owner',
    enum: ['owner', 'coordinator', 'contributor', 'reviewer'],
  })
  yourRole?: string | null;

  @ApiPropertyOptional({ type: ProjectPermissionsDto })
  permissions?: ProjectPermissionsDto;

  @ApiProperty({ type: String, example: '2026-09-12T00:00:00.000Z' })
  createdAt!: Date | string;

  @ApiProperty({ type: String, example: '2026-09-12T00:00:00.000Z' })
  updatedAt!: Date | string;
}

/**
 * DTO for project detail API response.
 */
export class ProjectDetailResponseDto {
  @ApiProperty({ type: ProjectResponseDto })
  project!: ProjectResponseDto;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'owner',
    enum: ['owner', 'coordinator', 'contributor', 'reviewer'],
  })
  yourRole?: string | null;

  @ApiPropertyOptional({ type: ProjectPermissionsDto })
  permissions?: ProjectPermissionsDto;
}

/**
 * DTO for project list API response.
 */
export class ProjectListResponseDto {
  @ApiProperty({ type: [ProjectResponseDto] })
  projects!: ProjectResponseDto[];

  @ApiPropertyOptional({ type: [ProjectResponseDto] })
  myProjects?: ProjectResponseDto[];

  @ApiPropertyOptional({ type: [ProjectResponseDto] })
  sharedProjects?: ProjectResponseDto[];

  @ApiProperty({ example: 1 })
  total!: number;
}

export class CheckIdentifierResponseDto {
  @ApiProperty({ example: true })
  available!: boolean;

  @ApiProperty({ example: 'DLGA' })
  identifier!: string;

  @ApiProperty({ example: 'DLGA2' })
  suggested!: string;
}

export class ProjectMutationMessageResponseDto {
  @ApiProperty({ example: 'Operation completed successfully' })
  message!: string;
}

export class ProjectRestoreResponseDto {
  @ApiProperty({ example: 'Project restored successfully' })
  message!: string;

  @ApiProperty({ type: ProjectResponseDto })
  project!: ProjectResponseDto;
}

export class ProjectLeadUpdatedResponseDto {
  @ApiProperty({ type: ProjectResponseDto })
  project!: ProjectResponseDto;
}

export class ProjectFavoriteToggleResponseDto {
  @ApiProperty({ example: 'p0eebc99-9c0b-4ef8-bb6d-6bb9bd380a44' })
  projectId!: string;

  @ApiProperty({ example: true })
  isFavorite!: boolean;
}

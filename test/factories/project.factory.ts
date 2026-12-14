export type ProjectRoleMock =
  'owner' | 'coordinator' | 'contributor' | 'reviewer';

export interface MockProject {
  id: string;
  name: string;
  identifier: string;
  description: string;
  institution: string | null;
  isActive: boolean;
  isArchived: boolean;
  archivedAt: Date | null;
  createdById: string;
  modules: string[];
  workItemSequence: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface MockProjectMember {
  projectId: string;
  userId: string;
  role: ProjectRoleMock;
  joinedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Builds a valid mock Project entity (Object Mother Pattern).
 */
export function buildMockProject(
  overrides: Partial<MockProject> = {},
): MockProject {
  return {
    id: overrides.id ?? '01920b92-4444-7444-8444-444444444444',
    name: overrides.name ?? 'Neural Scaling Laws Study',
    identifier: overrides.identifier ?? 'NSL',
    description:
      overrides.description ?? 'Empirical study of scaling behavior.',
    institution: overrides.institution ?? 'TDTU Research Lab',
    isActive: overrides.isActive ?? true,
    isArchived: overrides.isArchived ?? false,
    archivedAt: overrides.archivedAt ?? null,
    createdById:
      overrides.createdById ?? '01920b92-1111-7111-8111-111111111111',
    modules: overrides.modules ?? [
      'overview',
      'work_items',
      'pages',
      'library',
      'experiments',
    ],
    workItemSequence: overrides.workItemSequence ?? 0,
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: overrides.updatedAt ?? new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: overrides.deletedAt ?? null,
    ...overrides,
  };
}

/**
 * Builds a valid mock ProjectMember entity (Object Mother Pattern).
 */
export function buildMockProjectMember(
  overrides: Partial<MockProjectMember> = {},
): MockProjectMember {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    projectId: overrides.projectId ?? '01920b92-4444-7444-8444-444444444444',
    userId: overrides.userId ?? '01920b92-1111-7111-8111-111111111111',
    role: overrides.role ?? 'owner',
    joinedAt: overrides.joinedAt ?? now,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

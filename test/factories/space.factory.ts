export type SpaceTypeMock = 'personal' | 'project';

export interface MockSpace {
  id: string;
  type: SpaceTypeMock;
  ownerUserId: string | null;
  projectId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Builds a valid mock Personal Space entity (`space.id === user.id`).
 */
export function buildMockPersonalSpace(
  overrides: Partial<MockSpace> = {},
): MockSpace {
  const userId =
    overrides.ownerUserId ??
    overrides.id ??
    '01920b92-1111-7111-8111-111111111111';
  return {
    id: overrides.id ?? userId,
    type: 'personal',
    ownerUserId: userId,
    projectId: null,
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: overrides.updatedAt ?? new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

/**
 * Builds a valid mock Project Space entity (`space.id === project.id`).
 */
export function buildMockProjectSpace(
  overrides: Partial<MockSpace> = {},
): MockSpace {
  const projectId =
    overrides.projectId ??
    overrides.id ??
    '01920b92-4444-7444-8444-444444444444';
  return {
    id: overrides.id ?? projectId,
    type: 'project',
    ownerUserId: null,
    projectId,
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: overrides.updatedAt ?? new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

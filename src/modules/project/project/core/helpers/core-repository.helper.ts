import {
  Project,
  ProjectLabel,
  ProjectMember,
  ProjectPriority,
  ProjectState,
  SpaceLabel,
} from '@prisma/client';
import {
  MinimalUser,
  ProjectMemberWithUser,
  ProjectWithMembers,
} from '../types/project.type';

export const USER_SELECT = {
  id: true,
  email: true,
  profile: {
    select: {
      name: true,
      avatar: true,
    },
  },
} as const;

export const PROJECT_LIST_INCLUDE = {
  space: { select: { id: true } },
  lead: { select: USER_SELECT },
  members: {
    take: 20,
    include: {
      user: { select: USER_SELECT },
    },
  },
  labels: {
    include: {
      label: true,
    },
  },
  _count: {
    select: { members: true },
  },
} as const;

export const PROJECT_MUTATION_INCLUDE = {
  space: { select: { id: true } },
  lead: { select: USER_SELECT },
  members: {
    include: {
      user: { select: USER_SELECT },
    },
  },
  labels: {
    include: {
      label: true,
    },
  },
} as const;

export interface RawUserWithProfile {
  id: string;
  email: string | null;
  profile?: { name: string; avatar: string | null } | null;
}

export function mapMinimalUser(user: RawUserWithProfile): MinimalUser {
  return {
    id: user.id,
    email: user.email,
    name: user.profile?.name ?? 'User',
    avatar: user.profile?.avatar ?? null,
  };
}

export type RawProjectGraph = Project & {
  space?: { id: string } | null;
  state?: ProjectState | null;
  createdBy?: RawUserWithProfile | null;
  lead?: RawUserWithProfile | null;
  members?: Array<ProjectMember & { user: RawUserWithProfile }>;
  labels?: Array<ProjectLabel & { label: SpaceLabel }>;
};

export function mapProjectWithMembers(
  project: RawProjectGraph,
): ProjectWithMembers {
  const { createdBy, lead, members, space, ...rest } = project;
  const mappedMembers: ProjectMemberWithUser[] | undefined = members
    ? members.map((m) => ({
        ...m,
        user: mapMinimalUser(m.user),
      }))
    : undefined;

  return {
    ...rest,
    spaceId: space?.id ?? null,
    ...(createdBy ? { createdBy: mapMinimalUser(createdBy) } : {}),
    ...(lead ? { lead: mapMinimalUser(lead) } : {}),
    ...(mappedMembers ? { members: mappedMembers } : {}),
  };
}

export function sanitizeIdentifierPrefix(raw: string): string {
  return (
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '') || 'PROJ'
  );
}

export interface CreateProjectInput {
  name: string;
  identifier?: string | null;
  stateId?: string | null;
  priority?: ProjectPriority;
  startDate?: Date | null;
  targetDate?: Date | null;
  labelIds?: string[];
  avatar?: string;
  coverImage?: string;
  description?: string;
  institution?: string | null;
  modules?: string[];
  settings?: Record<string, unknown>;
}

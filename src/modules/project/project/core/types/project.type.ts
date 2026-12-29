import {
  Project,
  Role,
  ProjectLabel,
  ProjectState,
  SpaceLabel,
} from '@prisma/client';

import type { Permission } from '@/modules/identity/authz';

import type {
  MinimalUser,
  ProjectMemberWithUser,
  ProjectMemberListResponse,
  BulkAddProjectMembersResult,
} from '../../member/types/member.type';

export type {
  MinimalUser,
  ProjectMemberWithUser,
  ProjectMemberListResponse,
  BulkAddProjectMembersResult,
};

export interface ProjectPermissions {
  allowedPermissions: readonly Permission[];
  canEdit: boolean;
  canDelete: boolean;
  canArchive: boolean;
  canManageMembers: boolean;
  canLeave: boolean;
}

export type ProjectWithMembers = Project & {
  /** Canonical Space scope; never infer this from Project.id. */
  spaceId: string | null;
  state?: ProjectState | null;
  createdBy?: MinimalUser | null;
  lead?: MinimalUser | null;
  members?: ProjectMemberWithUser[];
  labels?: Array<ProjectLabel & { label: SpaceLabel }>;
};

export type EnrichedProject = ProjectWithMembers & {
  yourRole?: Role;
  permissions?: ProjectPermissions;
  isFavorite?: boolean;
  projectLabelsList?: SpaceLabel[];
};

export interface AllocatedIdentifier {
  identifier: string;
  sequenceNumber: number;
}

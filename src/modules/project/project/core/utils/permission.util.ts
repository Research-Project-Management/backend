import { Prisma, Role } from '@prisma/client';
import { ProjectPermissions } from '../types/project.type';
import {
  getPermissionsForRole,
  Role as AuthzRole,
} from '@/modules/identity/authz';

/**
 * Authoritatively calculates granular project capabilities based on the actor's role
 * and current lifecycle state of the project.
 *
 * Enforces Zero-Trust: Frontend must never calculate permissions; Backend is the SSOT.
 */
export function calculateProjectPermissions(
  role?: Role | null,
  isActive = true,
  isArchived = false,
): ProjectPermissions {
  const isOwner = role === Role.owner;

  if (!isActive || isArchived) {
    // In archived/inactive state, project settings are read-only.
    // Only an owner has the authority to permanently delete or restore from archive.
    return {
      allowedPermissions: [],
      canEdit: false,
      canDelete: isOwner,
      canArchive: false,
      canManageMembers: false,
      canLeave: true,
    };
  }

  return {
    allowedPermissions: role ? getPermissionsForRole(role as AuthzRole) : [],
    canEdit: isOwner,
    canDelete: isOwner,
    canArchive: isOwner,
    canManageMembers: isOwner,
    canLeave: true,
  };
}

/**
 * Redacts privileged link-sharing tokens from project settings for non-owners
 * so reviewers, contributors, coordinators, and pending invitees cannot escalate roles.
 */
export function sanitizeProjectSettingsForRole(
  settings: unknown,
  role?: Role | null,
): Prisma.JsonObject {
  const base: Prisma.JsonObject =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? { ...(settings as Prisma.JsonObject) }
      : {};

  if (role === Role.owner) {
    return base;
  }

  const rawLinkSharing = base.linkSharing;
  if (
    rawLinkSharing &&
    typeof rawLinkSharing === 'object' &&
    !Array.isArray(rawLinkSharing)
  ) {
    base.linkSharing = {
      enabled: Boolean(rawLinkSharing.enabled),
    };
  }

  return base;
}

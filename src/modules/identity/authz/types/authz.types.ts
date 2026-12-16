import { Role } from '../domain/role.enum';
import { Permission } from '../domain/permission.enum';

export type PermissionOverrideMap = Record<string, boolean>;

/**
 * Canonical immutable authorization contract attached by AuthzGuard (`request.authz`)
 * and consumed across controllers, services, realtime, and AI modules.
 */
export interface AuthzContext {
  readonly userId: string;
  readonly spaceId: string;
  readonly isPersonalSpace: boolean;
  readonly role: Role;
  readonly permissionBitmask: string;
  readonly effectivePermissions: readonly Permission[];
}

export interface MemberAccessContext {
  userId: string;
  projectId: string;
  role: Role;
  permissionOverrides: PermissionOverrideMap;
  effectivePermissions: readonly Permission[];
  /** Compact Hex BigInt representation of effective permissions for O(1) bitwise checks */
  permissionBitmask?: string;
  joinedAt?: Date;
}

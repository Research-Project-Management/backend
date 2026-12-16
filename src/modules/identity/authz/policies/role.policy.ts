import { Role, RoleHierarchy } from '../domain/role.enum';

/**
 * Specification / Policy Pattern: Pure role evaluation rules for Project Access.
 */
export class RolePolicy {
  public static matchesRole(
    actualRole: Role | string,
    requiredRole: Role | string,
  ): boolean {
    const normalizedRequiredRole = String(requiredRole).trim().toLowerCase();
    const normalizedActualRole = String(actualRole).trim().toLowerCase();
    return normalizedRequiredRole === normalizedActualRole;
  }

  public static satisfiesRequiredRoles(
    actualRole: Role | string,
    requiredRoles: ReadonlyArray<Role | string>,
  ): boolean {
    if (!requiredRoles || requiredRoles.length === 0) return true;
    return requiredRoles.some((requiredRole) =>
      this.matchesRole(actualRole, requiredRole),
    );
  }

  public static satisfiesMinRole(actualRole: Role, minRole: Role): boolean {
    const actualLevel = RoleHierarchy[actualRole] || 0;
    const requiredLevel = RoleHierarchy[minRole] || 0;
    return actualLevel >= requiredLevel;
  }
}

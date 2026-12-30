import {
  SetMetadata,
  CustomDecorator,
  createParamDecorator,
  ExecutionContext,
} from '@nestjs/common';
import { Role } from '../domain/role.enum';
import { Permission } from '../domain/permission.enum';
import { AuthzContext, MemberAccessContext } from '../types/authz.types';
import type { SpaceContext } from '@/core/space/space.types';

export const ROLES_KEY = 'roles';
export const MIN_ROLE_KEY = 'min_role';
export const PERMISSIONS_KEY = 'permissions';
export const NO_PROJECT_CONTEXT_KEY = 'no_project_context';
export const PROJECT_SPACE_ONLY_KEY = 'project_space_only';

/**
 * Valid role inputs: strictly the 4 canonical project roles.
 */
export type RoleInput = Role | `${Role}`;

/**
 * Standard @Roles(...) / @ProjectRoles(...) decorator for specifying allowed roles on routes.
 */
export const Roles = (...roles: RoleInput[]) =>
  SetMetadata(ROLES_KEY, roles as Role[]);

export const ProjectRoles = Roles;

/**
 * Minimum hierarchy-based role requirement.
 */
export const RequireRole = (minRole: Role) =>
  SetMetadata(MIN_ROLE_KEY, minRole);

/**
 * Standard @RequirePermission(...) decorator.
 * Enforces that the caller has all specified permissions in the project.
 */
export const RequirePermission = (
  ...permissions: Permission[]
): CustomDecorator<string> => SetMetadata(PERMISSIONS_KEY, permissions);

/**
 * Marks an endpoint as intentionally not requiring a project context.
 * Exempts the route from deny-by-default access checks in AuthzGuard.
 */
export const NoProjectContext = () => SetMetadata(NO_PROJECT_CONTEXT_KEY, true);

/** Marks a route as valid only for a project-owned Space. */
export const RequireProjectSpace = () =>
  SetMetadata(PROJECT_SPACE_ONLY_KEY, true);

/**
 * Injects the canonical immutable AuthzContext contract attached by AuthzGuard.
 */
export const CurrentAuthz = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthzContext | null => {
    const request = ctx.switchToHttp().getRequest();
    return request.authz ?? null;
  },
);

/**
 * Injects the canonical, authorization-checked Space context.
 * Domain modules should prefer this over raw route/query/body space IDs.
 */
export const CurrentSpace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SpaceContext | null => {
    const request = ctx.switchToHttp().getRequest();
    return request.spaceContext ?? null;
  },
);

/**
 * Injects the caller's resolved Project Role from request context.
 */
export const CurrentRole = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Role | null => {
    const request = ctx.switchToHttp().getRequest();
    return request.role ?? null;
  },
);

/**
 * Injects the authenticated user's project member record.
 */
export const CurrentMember = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): MemberAccessContext | null => {
    const request = ctx.switchToHttp().getRequest();
    return request.projectMember ?? null;
  },
);

/**
 * Canonical Space decorator injecting the authorized persisted Space UUID.
 */
export const ResolvedSpace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | null => {
    const request = ctx.switchToHttp().getRequest();
    return (
      request.spaceContext?.spaceId ??
      request.resolvedSpaceId ??
      request.spaceId ??
      request.resolvedProjectId ??
      request.projectId ??
      null
    );
  },
);

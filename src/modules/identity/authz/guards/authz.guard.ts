import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SpaceScopeService } from '@/core';
import type { SpaceContext } from '@/core/space/space.types';
import {
  ROLES_KEY,
  MIN_ROLE_KEY,
  PERMISSIONS_KEY,
  NO_PROJECT_CONTEXT_KEY,
  PROJECT_SPACE_ONLY_KEY,
  RoleInput,
} from '../decorators/authz.decorators';
import { Role } from '../domain/role.enum';
import { Permission } from '../domain/permission.enum';
import { RolePolicy } from '../policies/role.policy';
import { AuthzContext } from '../types/authz.types';
import { AuthzService } from '../authz.service';
import { AuthzConfigService } from '../config/authz.config';

interface ResolvedSpaceScope extends SpaceContext {
  isPersonalSpace: boolean;
}

async function resolveSpaceIdFromRequest(
  request: {
    params?: Record<string, unknown>;
    query?: Record<string, unknown>;
    body?: Record<string, unknown>;
  },
  userId: string,
  spaceScope: SpaceScopeService,
): Promise<ResolvedSpaceScope | null> {
  const spaceCandidates = [
    request.params?.spaceId,
    request.query?.spaceId,
    request.body?.spaceId,
    request.body?.destinationSpaceId,
  ];
  for (const rawSpaceId of spaceCandidates) {
    if (typeof rawSpaceId !== 'string') continue;
    const trimmedSpaceId = rawSpaceId.trim();
    if (!trimmedSpaceId) continue;
    const resolved = await spaceScope.resolveContext(trimmedSpaceId, userId);
    if (resolved.spaceType === 'personal') {
      return {
        spaceId: resolved.spaceId,
        spaceType: resolved.spaceType,
        isPersonalSpace: true,
      };
    }
    return {
      projectId: resolved.projectId,
      spaceId: resolved.spaceId,
      spaceType: resolved.spaceType,
      isPersonalSpace: false,
    };
  }

  const workItemId = request.params?.workItemId;
  if (
    typeof workItemId === 'string' &&
    typeof spaceScope.resolveWorkItemContext === 'function'
  ) {
    const resolved = await spaceScope.resolveWorkItemContext(
      workItemId,
      userId,
    );
    if (resolved) {
      return {
        ...resolved,
        isPersonalSpace: resolved.spaceType === 'personal',
      };
    }
  }

  return null;
}

@Injectable()
export class AuthzGuard implements CanActivate {
  private readonly logger = new Logger(AuthzGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly authzService: AuthzService,
    private readonly spaceScope: SpaceScopeService,
    @Optional() private readonly authzConfigService?: AuthzConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const targetClass = context.getClass();

    // 1. Check for explicit NoProjectContext exemption
    const isNoProjectContext = this.reflector.getAllAndOverride<boolean>(
      NO_PROJECT_CONTEXT_KEY,
      [handler, targetClass],
    );
    if (isNoProjectContext) {
      return true;
    }

    // 2. Extract metadata from route handler and class
    const requiredRoles = this.reflector.getAllAndOverride<RoleInput[]>(
      ROLES_KEY,
      [handler, targetClass],
    );
    const minRole = this.reflector.getAllAndOverride<Role>(MIN_ROLE_KEY, [
      handler,
      targetClass,
    ]);
    const requiredPermissions = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      [handler, targetClass],
    );
    const requiresProjectSpace = this.reflector.getAllAndOverride<boolean>(
      PROJECT_SPACE_ONLY_KEY,
      [handler, targetClass],
    );

    const request = context.switchToHttp().getRequest();
    const user = request.user;
    const userId = user?.sub || user?.id;

    // 3. Verify user authentication
    if (!user || !userId) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'AUTH_REQUIRED',
        message: 'Authentication required',
      });
    }

    // 4. Handle undeclared routes (no role, minRole, or permission)
    const hasAccessPolicy =
      (requiredRoles && requiredRoles.length > 0) ||
      !!minRole ||
      (requiredPermissions && requiredPermissions.length > 0);

    if (!hasAccessPolicy) {
      const enforcementMode =
        this.authzConfigService?.enforcementMode || 'enforce';
      if (enforcementMode === 'enforce') {
        this.logger.warn(
          `Deny-by-default blocked access to undeclared route: ${request.method} ${request.url} by user ${userId}`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: 'ACCESS_UNDECLARED',
          message: 'Access denied: Route has no declared access policy',
        });
      } else if (enforcementMode === 'report') {
        this.logger.warn(
          `Report-only: access to undeclared route permitted: ${request.method} ${request.url} by user ${userId}`,
        );
      }
      return true;
    }

    // 6. Resolve canonical Space context from route/query/body parameters
    const resolvedScope = await resolveSpaceIdFromRequest(
      request,
      String(userId),
      this.spaceScope,
    );

    if (!resolvedScope) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ACCESS_DENIED',
        message: 'Space context is required to enforce access permissions',
      });
    }

    const projectId = resolvedScope.projectId;
    const spaceId = resolvedScope.spaceId;
    const isPersonalSpace = resolvedScope.isPersonalSpace;

    if (requiresProjectSpace && isPersonalSpace) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'PROJECT_SPACE_REQUIRED',
        message: 'This route requires a project-owned space',
      });
    }

    request.resolvedProjectId = projectId;
    request.projectId = projectId;
    request.resolvedSpaceId = spaceId;
    request.spaceId = spaceId;
    request.isPersonalSpace = isPersonalSpace;
    request.spaceContext = Object.freeze({
      spaceId,
      spaceType: resolvedScope.spaceType,
      ...(resolvedScope.projectId
        ? { projectId: resolvedScope.projectId }
        : {}),
    });

    // 7. Resolve membership / personal-space access context through AuthzService
    const accessSubject = isPersonalSpace ? String(userId) : projectId;
    if (!accessSubject) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ACCESS_DENIED',
        message: 'Project space is missing its project relation',
      });
    }
    const accessContext = await this.authzService.getMemberAccessContext(
      accessSubject,
      String(userId),
    );

    if (!accessContext) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ACCESS_DENIED',
        message: 'Access denied',
      });
    }

    // Attach immutable AuthzContext contract + transitional fields for downstream callers
    const authzContext: AuthzContext = Object.freeze({
      userId: String(userId),
      spaceId,
      isPersonalSpace,
      role: accessContext.role,
      permissionBitmask: accessContext.permissionBitmask ?? '',
      effectivePermissions: accessContext.effectivePermissions,
    });
    request.authz = authzContext;
    request.role = accessContext.role;
    request.projectRole = accessContext.role;
    request.projectMember = accessContext;
    request.accessContext = accessContext;
    request.permissions = accessContext.effectivePermissions;

    // 8. Verify against Required Roles (Specification Pattern)
    if (
      requiredRoles &&
      requiredRoles.length > 0 &&
      !RolePolicy.satisfiesRequiredRoles(accessContext.role, requiredRoles)
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ROLE_INSUFFICIENT',
        message: 'Insufficient role for this action',
      });
    }

    // 9. Verify against Minimum Role Hierarchy (Specification Pattern)
    if (minRole && !RolePolicy.satisfiesMinRole(accessContext.role, minRole)) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ROLE_INSUFFICIENT',
        message: 'Insufficient role for this action',
      });
    }

    // 10. Verify against Required Permissions (Ultra-fast Bitmask Check)
    if (requiredPermissions && requiredPermissions.length > 0) {
      const hasAllPermissions = this.authzService.hasAllPermissions(
        requiredPermissions,
        accessContext.permissionBitmask,
        accessContext.role,
        accessContext.permissionOverrides,
      );

      if (!hasAllPermissions) {
        throw new ForbiddenException({
          statusCode: 403,
          code: 'ROLE_INSUFFICIENT',
          message: 'Insufficient role for this action',
        });
      }
    }

    return true;
  }
}

import { Injectable, Logger, ForbiddenException } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { Permission } from './domain/permission.enum';
import { Role, RoleHierarchy } from './domain/role.enum';
import { getPermissionsForRole } from './domain/permission.matrix';
import {
  PermissionBitmaskUtil,
  ALL_PERMISSIONS_MASK,
  evaluateMemberPermission,
} from './domain/permission.bitmask';
import {
  MemberAccessContext,
  PermissionOverrideMap,
} from './types/authz.types';
import { AUTHZ_REDIS_KEYS } from './config/authz.constants';
import { AuthzRepository } from './authz.repository';

@Injectable()
export class AuthzService {
  private readonly logger = new Logger(AuthzService.name);
  private static readonly ACCESS_CACHE_TTL = 600; // 10 minutes

  constructor(
    private readonly authzRepository: AuthzRepository,
    private readonly redisCache: RedisCacheService,
  ) {}

  /**
   * Fetches the member's complete access context (Role, Overrides, Effective Permissions)
   * with ultra-fast Redis caching.
   */
  async getMemberAccessContext(
    projectId: string,
    userId: string,
  ): Promise<MemberAccessContext | null> {
    if (!projectId || !userId) return null;
    if (projectId.trim().toLowerCase() === userId.trim().toLowerCase()) {
      return {
        projectId: userId,
        userId,
        role: Role.OWNER,
        permissionOverrides: {},
        effectivePermissions: this.getRolePermissions(Role.OWNER),
        permissionBitmask: PermissionBitmaskUtil.toHex(ALL_PERMISSIONS_MASK),
      };
    }

    const cacheKey = AUTHZ_REDIS_KEYS.context(projectId, userId);

    // 1. Try Redis cache first
    try {
      const cachedContext =
        await this.redisCache.get<MemberAccessContext>(cacheKey);
      if (cachedContext) return cachedContext;
    } catch (error) {
      this.logger.warn(
        `Redis access context cache lookup error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // 2. Query Repository
    const accessContext = await this.authzRepository.findMemberAccessContext(
      projectId,
      userId,
    );
    if (accessContext) {
      await this.redisCache
        .set(cacheKey, accessContext, AuthzService.ACCESS_CACHE_TTL)
        .catch((_error) => {
          /* Best-effort Redis cache population for access context */
        });
      return accessContext;
    }

    return null;
  }

  /**
   * Fetches a user's role in a project.
   */
  async getRole(projectId: string, userId: string): Promise<Role | null> {
    const accessContext = await this.getMemberAccessContext(projectId, userId);
    return accessContext ? accessContext.role : null;
  }

  /**
   * Evaluates if a given role + overrides allows a specific permission.
   * Priority: OWNER Superuser -> Explicit Override -> Role Baseline.
   */
  hasPermission(
    role: Role,
    permission: Permission,
    overrides?: PermissionOverrideMap | null,
    bitmaskHex?: string,
  ): boolean {
    if (bitmaskHex !== undefined && bitmaskHex !== '') {
      const bitmask = PermissionBitmaskUtil.fromHex(bitmaskHex);
      if (bitmask !== 0n || bitmaskHex.trim().toLowerCase() === '0x0') {
        return PermissionBitmaskUtil.has(bitmask, permission);
      }
    }
    return evaluateMemberPermission(role, permission, overrides);
  }

  /**
   * Fast batch check for all required permissions in a single bitwise operation.
   */
  hasAllPermissions(
    permissions: readonly Permission[],
    bitmaskHex?: string,
    role?: Role,
    overrides?: PermissionOverrideMap | null,
  ): boolean {
    if (!permissions || permissions.length === 0) return true;

    if (bitmaskHex !== undefined && bitmaskHex !== '') {
      const bitmask = PermissionBitmaskUtil.fromHex(bitmaskHex);
      if (bitmask !== 0n || bitmaskHex.trim().toLowerCase() === '0x0') {
        return PermissionBitmaskUtil.hasAll(bitmask, permissions);
      }
    }

    if (role) {
      const bitmask = PermissionBitmaskUtil.computeEffectiveBitmask(
        role,
        overrides,
      );
      return PermissionBitmaskUtil.hasAll(bitmask, permissions);
    }

    return false;
  }

  /**
   * Retrieves default baseline permissions mapped to a given role.
   */
  getRolePermissions(role: Role): readonly Permission[] {
    return getPermissionsForRole(role);
  }

  /**
   * Checks if user's role meets or exceeds a minimum role hierarchy level.
   */
  hasRole(role: Role, minRole: Role): boolean {
    const userLevel = RoleHierarchy[role] || 0;
    const requiredLevel = RoleHierarchy[minRole] || 0;
    return userLevel >= requiredLevel;
  }

  /**
   * Enforces that a user has a specific permission in a project.
   * Seamlessly checks Owner bypass -> Explicit Overrides -> Role Baseline.
   */
  async requirePermission(
    projectId: string,
    userId: string,
    permission: Permission,
  ): Promise<MemberAccessContext> {
    const accessContext = await this.getMemberAccessContext(projectId, userId);
    if (!accessContext) {
      throw new ForbiddenException(
        'Access denied: You are not a member of this project',
      );
    }

    if (
      !this.hasPermission(
        accessContext.role,
        permission,
        accessContext.permissionOverrides,
        accessContext.permissionBitmask,
      )
    ) {
      throw new ForbiddenException(
        `Access denied: Missing required permission '${permission}'`,
      );
    }

    return accessContext;
  }

  /**
   * Evicts cached access context and role keys from Redis.
   */
  async invalidateAccessCache(
    projectId: string,
    userId: string,
  ): Promise<void> {
    const contextCacheKey = AUTHZ_REDIS_KEYS.context(projectId, userId);
    const roleCacheKey = AUTHZ_REDIS_KEYS.role(projectId, userId);

    await Promise.all([
      this.redisCache.del(contextCacheKey).catch((_error) => {
        // Best-effort cache eviction must not break permission updates
      }),
      this.redisCache.del(roleCacheKey).catch((_error) => {
        // Best-effort cache eviction for legacy role key
      }),
    ]);
  }
}

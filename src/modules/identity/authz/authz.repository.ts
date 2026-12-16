import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { isUUID } from 'class-validator';
import { Role } from './domain/role.enum';
import { MemberAccessContext } from './types/authz.types';
import {
  PermissionBitmaskUtil,
  computeEffectivePermissions,
} from './domain/permission.bitmask';

@Injectable()
export class AuthzRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Queries core MemberAccessContext (role and computed permissions/bitmask) without unrelated user profile joins.
   */
  async findMemberAccessContext(
    projectId: string,
    userId: string,
  ): Promise<MemberAccessContext | null> {
    if (!projectId || !userId || !isUUID(projectId) || !isUUID(userId)) {
      return null;
    }

    const member = await this.prisma.projectMember.findFirst({
      where: {
        projectId,
        userId,
        project: { deletedAt: null },
      },
      select: {
        projectId: true,
        userId: true,
        role: true,
        joinedAt: true,
      },
    });

    if (!member) return null;

    const role = member.role as Role;
    const effectivePermissions = computeEffectivePermissions(role);
    const permissionBitmask = PermissionBitmaskUtil.toHex(
      PermissionBitmaskUtil.computeEffectiveBitmask(role),
    );

    return {
      projectId: member.projectId,
      userId: member.userId,
      role,
      permissionOverrides: {},
      effectivePermissions,
      permissionBitmask,
      joinedAt: member.joinedAt,
    };
  }
}

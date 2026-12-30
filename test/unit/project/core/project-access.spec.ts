import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromPartial } from '@total-typescript/shoehorn';
import { RedisCacheService } from '@/core/infrastructure/redis/cache.service';
import { ProjectCacheInvalidationListener } from '@/modules/project/project/core/listeners/project-cache-invalidation.listener';
import { MemberRepository } from '@/modules/project/project/member/member.repository';
import { MemberService } from '@/modules/project/project/member/member.service';
import { Role as PrismaRole } from '@prisma/client';
import {
  ALL_PERMISSIONS_MASK,
  AuthzConfigService,
  AuthzGuard,
  AuthzService,
  computeEffectivePermissions,
  decodeBitmaskToPermissions,
  encodePermissionsToBitmask,
  evaluateMemberPermission,
  ORDERED_PERMISSIONS,
  Permission,
  PERMISSION_TO_BIT,
  PermissionBitmaskUtil,
  ROLE_BASE_BITMASKS,
  ROLE_PERMISSIONS,
  PROJECT_SPACE_ONLY_KEY,
  Role,
} from '@/modules/identity/authz';
import type { SpaceScopeService } from '@/core';

describe('Project Access Control: Bitmask RBAC, ABAC Policies, Guard & Cache Eviction', () => {
  describe('Permission Bitmask Engine & Role Matrix Parity', () => {
    it('maps all 59 unique permissions into distinct power-of-two bits within PostgreSQL BIGINT range', () => {
      const allPerms = Object.values(Permission);
      expect(allPerms).toHaveLength(59);
      expect(ORDERED_PERMISSIONS).toHaveLength(59);

      const seenBits = new Set<bigint>();
      for (const perm of ORDERED_PERMISSIONS) {
        const bit = PERMISSION_TO_BIT[perm];
        expect(bit > 0n).toBe(true);
        expect(bit & (bit - 1n)).toBe(0n);
        expect(seenBits.has(bit)).toBe(false);
        seenBits.add(bit);
      }
      expect(seenBits.size).toBe(59);
      expect(ALL_PERMISSIONS_MASK).toBe((1n << 59n) - 1n);
      expect(ALL_PERMISSIONS_MASK).toBeLessThan(9223372036854775807n);
    });

    it('round-trips subsets, ALL_PERMISSIONS_MASK, 0n, hex strings, and matches ROLE_PERMISSIONS for every role', () => {
      const sample = [
        Permission.PROJECT_READ,
        Permission.DOCUMENT_COMPILE,
        Permission.LIBRARY_UPLOAD,
        Permission.AI_EXECUTE,
      ];
      expect(
        decodeBitmaskToPermissions(encodePermissionsToBitmask(sample)),
      ).toEqual(expect.arrayContaining(sample));
      expect(decodeBitmaskToPermissions(ALL_PERMISSIONS_MASK)).toHaveLength(59);
      expect(decodeBitmaskToPermissions(0n)).toEqual([]);

      for (const role of Object.values(Role)) {
        const legacy = new Set(ROLE_PERMISSIONS[role]);
        const bitmask = new Set(
          decodeBitmaskToPermissions(ROLE_BASE_BITMASKS[role]),
        );
        expect(bitmask).toEqual(legacy);
      }

      const coordMask = ROLE_BASE_BITMASKS[Role.COORDINATOR];
      const hex = PermissionBitmaskUtil.toHex(coordMask);
      expect(hex.startsWith('0x')).toBe(true);
      expect(PermissionBitmaskUtil.fromHex(hex)).toBe(coordMask);
      expect(PermissionBitmaskUtil.fromHex(null)).toBe(0n);
      expect(PermissionBitmaskUtil.fromHex('invalid-hex')).toBe(0n);
    });

    it('enforces OWNER bypass, member-level grant/deny overrides, computeEffectivePermissions, and O(1) hasAll/hasAny', () => {
      expect(
        PermissionBitmaskUtil.evaluate(Role.OWNER, Permission.DOCUMENT_DELETE, {
          [Permission.DOCUMENT_DELETE]: false,
        }),
      ).toBe(true);
      expect(
        PermissionBitmaskUtil.computeEffectiveBitmask(Role.OWNER, {
          [Permission.DOCUMENT_DELETE]: false,
        }),
      ).toBe(ALL_PERMISSIONS_MASK);
      expect(computeEffectivePermissions(Role.OWNER)).toHaveLength(59);

      expect(
        PermissionBitmaskUtil.evaluate(
          Role.REVIEWER,
          Permission.WORK_ITEM_APPROVE,
        ),
      ).toBe(true);
      expect(
        PermissionBitmaskUtil.evaluate(
          Role.REVIEWER,
          Permission.WORK_ITEM_UPDATE,
        ),
      ).toBe(false);
      expect(
        PermissionBitmaskUtil.evaluate(
          Role.CONTRIBUTOR,
          Permission.WORK_ITEM_APPROVE,
        ),
      ).toBe(false);

      expect(
        PermissionBitmaskUtil.evaluate(
          Role.REVIEWER,
          Permission.LIBRARY_UPLOAD,
        ),
      ).toBe(false);
      expect(
        PermissionBitmaskUtil.evaluate(
          Role.REVIEWER,
          Permission.LIBRARY_UPLOAD,
          { [Permission.LIBRARY_UPLOAD]: true },
        ),
      ).toBe(true);

      expect(
        evaluateMemberPermission(
          Role.CONTRIBUTOR,
          Permission.WORK_ITEM_DELETE,
          {
            [Permission.WORK_ITEM_DELETE]: false,
          },
        ),
      ).toBe(false);

      const effective = computeEffectivePermissions(Role.CONTRIBUTOR, {
        [Permission.WORK_ITEM_DELETE]: false,
        [Permission.PROJECT_MANAGE_MEMBERS]: true,
      });
      expect(effective).not.toContain(Permission.WORK_ITEM_DELETE);
      expect(effective).toContain(Permission.PROJECT_MANAGE_MEMBERS);

      const coordinatorMask = ROLE_BASE_BITMASKS[Role.COORDINATOR];
      expect(
        PermissionBitmaskUtil.hasAll(coordinatorMask, [
          Permission.WORK_ITEM_CREATE,
          Permission.DOCUMENT_COMPILE,
        ]),
      ).toBe(true);
      expect(
        PermissionBitmaskUtil.hasAll(coordinatorMask, [
          Permission.WORK_ITEM_CREATE,
          Permission.PROJECT_DELETE,
        ]),
      ).toBe(false);
      expect(
        PermissionBitmaskUtil.hasAny(coordinatorMask, [
          Permission.PROJECT_DELETE,
          Permission.DOCUMENT_COMPILE,
        ]),
      ).toBe(true);
      expect(
        PermissionBitmaskUtil.hasAny(coordinatorMask, [
          Permission.PROJECT_DELETE,
          Permission.PROJECT_CREATE,
        ]),
      ).toBe(false);
    });
  });

  describe('AuthzGuard (Scope Context & Membership Enforcement)', () => {
    const projectAId = 'a0000000-0000-4000-8000-000000000001';
    const userAId = 'u0000000-0000-4000-8000-000000000001';
    const userBId = 'u0000000-0000-4000-8000-000000000002';

    it('rejects requests without project/space context, rejects non-members, and attaches resolvedProjectId for authorized members', async () => {
      const guard = new AuthzGuard(
        fromPartial<Reflector>({
          getAllAndOverride: jest.fn((key: string) => {
            if (key === 'roles') return [Role.CONTRIBUTOR];
            if (key === 'min_role') return Role.CONTRIBUTOR;
            if (key === 'no_project_context') return false;
            return undefined;
          }),
        }),
        fromPartial<AuthzService>({
          getMemberAccessContext: jest.fn(
            async (projId: string, uId: string) => {
              if (projId === projectAId && uId === userAId) {
                return {
                  projectId: projectAId,
                  userId: userAId,
                  role: Role.CONTRIBUTOR,
                  permissionOverrides: {},
                  effectivePermissions: [],
                  permissionBitmask: PermissionBitmaskUtil.toHex(
                    ROLE_BASE_BITMASKS[Role.CONTRIBUTOR],
                  ),
                };
              }
              return null;
            },
          ),
          hasRole: jest.fn().mockReturnValue(true),
          hasPermission: jest.fn().mockReturnValue(true),
        }),
        fromPartial<SpaceScopeService>({
          resolveContext: jest.fn(async (spaceId: string) => ({
            spaceId,
            spaceType: 'project' as const,
            projectId: projectAId,
          })),
        }),
        fromPartial<AuthzConfigService>({
          enforcementMode: 'enforce',
          isOperator: jest.fn().mockReturnValue(false),
        }),
      );

      const makeCtx = (req: Record<string, unknown>) =>
        fromPartial<ExecutionContext>({
          getHandler: () => (() => undefined) as never,
          getClass: () => class Dummy {} as never,
          switchToHttp: () => ({ getRequest: () => req }),
        });

      // Missing project/space context rejected
      await expect(
        guard.canActivate(
          makeCtx({
            user: { sub: userBId },
            params: {},
            headers: {},
          }),
        ),
      ).rejects.toThrow(ForbiddenException);

      // Authorized member
      const memberReq: Record<string, unknown> = {
        user: { sub: userAId },
        params: { spaceId: projectAId },
        headers: {},
      };
      await expect(guard.canActivate(makeCtx(memberReq))).resolves.toBe(true);
      expect(memberReq.resolvedProjectId).toBe(projectAId);
      expect(Object.isFrozen(memberReq.authz)).toBe(true);
      expect(memberReq.authz).toMatchObject({
        userId: userAId,
        spaceId: projectAId,
        isPersonalSpace: false,
        role: Role.CONTRIBUTOR,
      });

      // Non-member rejected
      await expect(
        guard.canActivate(
          makeCtx({
            user: { sub: userBId },
            params: { spaceId: projectAId },
            headers: {},
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('uses the canonical persisted personal space with OWNER role', async () => {
      const guard = new AuthzGuard(
        fromPartial<Reflector>({
          getAllAndOverride: jest.fn((key: string) => {
            if (key === 'min_role') return Role.CONTRIBUTOR;
            if (key === 'no_project_context') return false;
            return undefined;
          }),
        }),
        fromPartial<AuthzService>({
          getMemberAccessContext: jest.fn(
            async (projId: string, uId: string) => {
              if (projId === userAId && uId === userAId) {
                return {
                  projectId: userAId,
                  userId: userAId,
                  role: Role.OWNER,
                  permissionOverrides: {},
                  effectivePermissions: [],
                  permissionBitmask:
                    PermissionBitmaskUtil.toHex(ALL_PERMISSIONS_MASK),
                };
              }
              return null;
            },
          ),
        }),
        fromPartial<SpaceScopeService>({
          resolveContext: jest.fn().mockResolvedValue({
            spaceId: 'personal-space-id',
            spaceType: 'personal',
          }),
        }),
        fromPartial<AuthzConfigService>({
          enforcementMode: 'enforce',
          isOperator: jest.fn().mockReturnValue(false),
        }),
      );

      const personalReq: Record<string, unknown> = {
        user: { sub: userAId },
        params: { spaceId: userAId },
        headers: {},
      };
      const ctx = fromPartial<ExecutionContext>({
        getHandler: () => (() => undefined) as never,
        getClass: () => class Dummy {} as never,
        switchToHttp: () => ({ getRequest: () => personalReq }),
      });

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(personalReq.resolvedProjectId).toBeUndefined();
      expect(personalReq.isPersonalSpace).toBe(true);
      expect(personalReq.role).toBe(Role.OWNER);
      expect(Object.isFrozen(personalReq.authz)).toBe(true);
      expect(personalReq.authz).toMatchObject({
        userId: userAId,
        spaceId: 'personal-space-id',
        isPersonalSpace: true,
        role: Role.OWNER,
      });
    });

    it('rejects personal space requests for project-only routes before service access', async () => {
      const guard = new AuthzGuard(
        fromPartial<Reflector>({
          getAllAndOverride: jest.fn((key: string) => {
            if (key === PROJECT_SPACE_ONLY_KEY) return true;
            if (key === 'permissions') return [Permission.PROJECT_READ];
            if (key === 'no_project_context') return false;
            return undefined;
          }),
        }),
        fromPartial<AuthzService>({
          getMemberAccessContext: jest.fn().mockResolvedValue({
            projectId: userAId,
            userId: userAId,
            role: Role.OWNER,
            permissionOverrides: {},
            effectivePermissions: ROLE_PERMISSIONS[Role.OWNER],
            permissionBitmask:
              PermissionBitmaskUtil.toHex(ALL_PERMISSIONS_MASK),
          }),
        }),
        fromPartial<SpaceScopeService>({
          resolveContext: jest.fn().mockResolvedValue({
            spaceId: userAId,
            spaceType: 'personal',
          }),
        }),
        fromPartial<AuthzConfigService>({ enforcementMode: 'enforce' }),
      );

      const ctx = fromPartial<ExecutionContext>({
        getHandler: () => (() => undefined) as never,
        getClass: () => class Dummy {} as never,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: userAId },
            params: { spaceId: userAId },
          }),
        }),
      });

      await expect(guard.canActivate(ctx)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PROJECT_SPACE_REQUIRED' }),
      });
    });
  });

  describe('ProjectCacheInvalidationListener (Zero-Latency Access Revocation)', () => {
    it('evicts member context, role, and permission keys on member_removed, member_updated, and ownership_transferred', async () => {
      const del = jest.fn().mockResolvedValue(1);
      const listener = new ProjectCacheInvalidationListener(
        fromPartial<RedisCacheService>({
          del,
          delPattern: jest.fn().mockResolvedValue(1),
        }),
      );

      const projectId = 'proj-9999-uuid';
      await listener.handleProjectChanged({
        projectId,
        verb: 'member_removed',
        entityId: projectId,
        oldValue: 'u-kicked',
      });
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:${projectId}:u-kicked`,
      );
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:role:${projectId}:u-kicked`,
      );
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:perms:${projectId}:u-kicked`,
      );

      del.mockClear();
      await listener.handleProjectChanged({
        projectId,
        verb: 'member_updated',
        entityId: projectId,
        userId: 'u-demoted',
      });
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:${projectId}:u-demoted`,
      );

      del.mockClear();
      await listener.handleProjectChanged({
        projectId,
        verb: 'ownership_transferred',
        entityId: projectId,
        oldValue: 'u-old-owner',
        newValue: 'u-new-owner',
      });
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:${projectId}:u-old-owner`,
      );
      expect(del).toHaveBeenCalledWith(
        `flux:proj:access:${projectId}:u-new-owner`,
      );
    });
  });

  describe('MemberService Privilege Escalation Protection', () => {
    it('blocks non-OWNER actors (e.g. COORDINATOR) from adding, promoting to, demoting, or removing an OWNER', async () => {
      const projectId = 'a0000000-0000-4000-8000-000000000001';
      const actorId = 'u0000000-0000-4000-8000-000000000010';
      const targetUserId = 'u0000000-0000-4000-8000-000000000020';

      const findMember = jest.fn();
      const memberService = new MemberService(
        fromPartial<MemberRepository>({
          findProject: jest.fn().mockResolvedValue({ id: projectId }),
          findUser: jest.fn().mockResolvedValue({ id: targetUserId }),
          findMember,
        }),
      );

      // (a) Add a user as OWNER
      findMember.mockResolvedValueOnce(null);
      await expect(
        memberService.addMember(
          projectId,
          { userId: targetUserId, role: PrismaRole.owner },
          actorId,
          Role.COORDINATOR,
        ),
      ).rejects.toThrow(ForbiddenException);

      // (b) Promote a CONTRIBUTOR to OWNER
      findMember.mockResolvedValueOnce({ role: PrismaRole.contributor });
      await expect(
        memberService.updateMemberRole(
          projectId,
          targetUserId,
          { role: PrismaRole.owner },
          actorId,
          Role.COORDINATOR,
        ),
      ).rejects.toThrow(ForbiddenException);

      // (c) Demote an OWNER
      findMember.mockResolvedValueOnce({ role: PrismaRole.owner });
      await expect(
        memberService.updateMemberRole(
          projectId,
          targetUserId,
          { role: PrismaRole.contributor },
          actorId,
          Role.COORDINATOR,
        ),
      ).rejects.toThrow(ForbiddenException);

      // (d) Remove an OWNER
      findMember.mockResolvedValueOnce({ role: PrismaRole.owner });
      await expect(
        memberService.removeMember(
          projectId,
          targetUserId,
          actorId,
          Role.COORDINATOR,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});

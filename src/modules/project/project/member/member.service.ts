import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RedisCacheService } from '@/core';
import { Role, EntityType } from '@prisma/client';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { MemberRepository } from './member.repository';
import { AddProjectMemberDto, BulkAddProjectMembersDto } from './dto/add.dto';
import { UpdateProjectMemberDto } from './dto/update.dto';
import { QueryProjectMembersDto } from './dto/query.dto';
import {
  ProjectMemberListResponse,
  BulkAddProjectMembersResult,
  ProjectMemberWithUser,
} from './types/member.type';
import { isOwner, canDemoteOrRemoveOwner } from './utils/role.util';
import { CACHE_KEYS } from '../core/constants/cache.constant';
import { AUTHZ_REDIS_KEYS } from '@/modules/identity/authz';
import {
  IdentityFacade,
  AUDIT_ACTIONS,
  AuditOutcome,
  AuditSeverity,
} from '@/modules/identity/identity.facade';
import { WORK_ITEM_REDIS_KEYS } from '@/modules/project/work-item';

@Injectable()
export class MemberService {
  constructor(
    private readonly memberRepo: MemberRepository,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly identityFacade?: IdentityFacade,
  ) {}

  /**
   * List all project members with optional role and search filters.
   */
  async getMembers(
    projectId: string,
    query?: QueryProjectMembersDto,
  ): Promise<ProjectMemberListResponse> {
    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const page = query?.page && query.page > 0 ? query.page : 1;
    const limit = query?.limit && query.limit > 0 ? query.limit : 50;
    const skip = (page - 1) * limit;

    const [members, total] = await Promise.all([
      this.memberRepo.findMembers(projectId, {
        role: query?.role,
        search: query?.search?.trim(),
        take: limit,
        skip,
      }),
      this.memberRepo.countMembers(projectId, {
        role: query?.role,
        search: query?.search?.trim(),
      }),
    ]);

    return {
      members,
      total,
      page,
      limit,
    };
  }

  /**
   * Get a single project member by their User ID.
   */
  async getMember(
    projectId: string,
    userId: string,
  ): Promise<{ member: ProjectMemberWithUser }> {
    const member = await this.memberRepo.findMember(projectId, userId);
    if (!member) {
      throw new NotFoundException('Project member not found');
    }
    return { member };
  }

  /**
   * Add a single member to a project.
   * Enforces:
   * 1. Cannot add duplicate members.
   * 2. Cannot invite a user as owner (ownership is only via project creation or transfer).
   * 3. The invited user must exist in the system.
   */
  async addMember(
    projectId: string,
    dto: AddProjectMemberDto,
    actorId?: string,
    actorRole?: Role | string,
  ): Promise<{ message: string; member: ProjectMemberWithUser }> {
    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const existing = await this.memberRepo.findMember(projectId, dto.userId);
    if (existing) {
      throw new BadRequestException('User is already a member of this project');
    }

    const targetUser = await this.memberRepo.findUser(dto.userId);
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }

    const role = dto.role || Role.contributor;
    this.assertActorCanManageOwnerBoundary(actorRole, role);

    const member = await this.memberRepo.createMember(
      projectId,
      dto.userId,
      role,
    );

    await this.invalidateMemberCaches(projectId, dto.userId);

    this.eventEmitter?.emit(
      'project.member_added',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'member_added',
        field: 'members',
        newValue: dto.userId,
        actorId: actorId || '',
        projectId,
      }),
    );

    await this.identityFacade?.recordAudit({
      actorId,
      action: AUDIT_ACTIONS.PROJECT_MEMBER_INVITED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.info,
      projectId,
      targetType: 'user',
      targetId: dto.userId,
      metadata: { role },
    });

    return {
      message: 'Project member added successfully',
      member,
    };
  }

  /**
   * Bulk-add multiple members to a project.
   */
  async bulkAddMembers(
    projectId: string,
    dto: BulkAddProjectMembersDto,
    actorId?: string,
    actorRole?: Role | string,
  ): Promise<BulkAddProjectMembersResult> {
    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const targetRole = dto.role || Role.contributor;
    this.assertActorCanManageOwnerBoundary(actorRole, targetRole);

    const addedMembers: ProjectMemberWithUser[] = [];
    let skippedCount = 0;

    for (const userId of dto.userIds) {
      const existing = await this.memberRepo.findMember(projectId, userId);
      if (existing) {
        skippedCount++;
        continue;
      }

      const targetUser = await this.memberRepo.findUser(userId);
      if (!targetUser) {
        skippedCount++;
        continue;
      }

      const member = await this.memberRepo.createMember(
        projectId,
        userId,
        targetRole,
      );
      addedMembers.push(member);
      await this.invalidateMemberCaches(projectId, userId);
    }

    if (addedMembers.length > 0) {
      this.eventEmitter?.emit(
        'project.member_added',
        new DomainActivityEvent({
          entityType: EntityType.project,
          entityId: projectId,
          verb: 'members_bulk_added',
          actorId: actorId || '',
          projectId,
        }),
      );
    }

    return {
      addedCount: addedMembers.length,
      skippedCount,
      members: addedMembers,
    };
  }

  /**
   * Update a project member's role.
   * Enforces:
   * 1. Last-Owner Protection: cannot demote the only owner of the project.
   */
  async updateMemberRole(
    projectId: string,
    targetUserId: string,
    dto: UpdateProjectMemberDto,
    actorId?: string,
    actorRole?: Role | string,
  ): Promise<{ message: string; member: ProjectMemberWithUser }> {
    const existing = await this.memberRepo.findMember(projectId, targetUserId);
    if (!existing) {
      throw new NotFoundException('Project member not found');
    }

    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    this.assertActorCanManageOwnerBoundary(actorRole, existing.role);
    this.assertActorCanManageOwnerBoundary(actorRole, dto.role);

    let member: ProjectMemberWithUser;
    if (typeof this.memberRepo.updateMemberRoleAtomic === 'function') {
      const outcome = await this.memberRepo.updateMemberRoleAtomic(
        projectId,
        targetUserId,
        dto.role,
      );
      if (outcome.blockedLastOwner) {
        throw new ForbiddenException(
          'Cannot demote the only owner of the project. Elevate another member first.',
        );
      }
      if (!outcome.member) {
        throw new NotFoundException('Project member not found');
      }
      member = outcome.member;
    } else {
      // Single-Owner Protection: cannot demote the only owner
      if (isOwner(existing.role)) {
        const ownerCount = await this.memberRepo.countOwners(projectId);
        if (!canDemoteOrRemoveOwner(ownerCount)) {
          throw new ForbiddenException(
            'Cannot demote the only owner of the project. Elevate another member first.',
          );
        }
      }

      member = await this.memberRepo.updateMemberRole(
        projectId,
        targetUserId,
        dto.role,
      );
    }

    await this.invalidateMemberCaches(projectId, targetUserId);

    this.eventEmitter?.emit(
      'project.member_updated',
      Object.assign(
        new DomainActivityEvent({
          entityType: EntityType.project,
          entityId: projectId,
          verb: 'member_updated',
          field: 'role',
          oldValue: existing.role,
          newValue: dto.role,
          actorId: actorId || '',
          projectId,
        }),
        { targetUserId, userId: targetUserId, newRole: dto.role },
      ),
    );

    await this.identityFacade?.recordAudit({
      actorId,
      action: AUDIT_ACTIONS.PROJECT_MEMBER_ROLE_UPDATED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.info,
      projectId,
      targetType: 'user',
      targetId: targetUserId,
      metadata: { oldRole: existing.role, newRole: dto.role },
    });

    return {
      message: 'Project member role updated successfully',
      member,
    };
  }

  /**
   * Remove a member from a project.
   * Enforces:
   * 1. Last Owner Protection: cannot remove the only owner.
   * 2. Unassigns all active work items currently assigned to this user in this project.
   */
  async removeMember(
    projectId: string,
    targetUserId: string,
    actorId?: string,
    actorRole?: Role | string,
  ): Promise<{ message: string }> {
    const existing = await this.memberRepo.findMember(projectId, targetUserId);
    if (!existing) {
      throw new NotFoundException('Project member not found');
    }

    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    this.assertActorCanManageOwnerBoundary(actorRole, existing.role);

    let affectedWorkItemIds: string[] = [];
    if (typeof this.memberRepo.removeMemberWithCleanup === 'function') {
      const outcome = await this.memberRepo.removeMemberWithCleanup(
        projectId,
        targetUserId,
      );
      if (outcome.blockedLastOwner) {
        throw new ForbiddenException(
          'Cannot remove the only owner of the project. Transfer ownership to another member first.',
        );
      }
      affectedWorkItemIds = outcome.affectedWorkItemIds;
    } else {
      // Last-Owner Invariant: cannot remove the only owner
      if (isOwner(existing.role)) {
        const ownerCount = await this.memberRepo.countOwners(projectId);
        if (!canDemoteOrRemoveOwner(ownerCount)) {
          throw new ForbiddenException(
            'Cannot remove the only owner of the project. Transfer ownership to another member first.',
          );
        }
      }

      // Unassign work items assigned to this member in this project to prevent ghost assignees
      await this.memberRepo.unassignMemberWorkItems(projectId, targetUserId);

      // Delete membership
      await this.memberRepo.deleteMember(projectId, targetUserId);
    }

    await this.invalidateMemberCaches(
      projectId,
      targetUserId,
      affectedWorkItemIds,
    );

    for (const workItemId of affectedWorkItemIds) {
      this.eventEmitter?.emit('work-item.updated', {
        workItemId,
        entityId: workItemId,
        projectId,
        actorId: actorId || targetUserId,
        verb: 'unassigned',
        field: 'assignee',
      });
    }

    this.eventEmitter?.emit(
      'project.member_removed',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'member_removed',
        field: 'members',
        oldValue: targetUserId,
        actorId: actorId || '',
        projectId,
      }),
    );

    await this.identityFacade?.recordAudit({
      actorId,
      action: AUDIT_ACTIONS.PROJECT_MEMBER_REMOVED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.warning,
      projectId,
      targetType: 'user',
      targetId: targetUserId,
    });

    return { message: 'Project member removed successfully' };
  }

  /**
   * Self-leave project action by caller.
   */
  async leaveProject(
    projectId: string,
    userId: string,
  ): Promise<{ message: string }> {
    return this.removeMember(projectId, userId, userId);
  }

  /**
   * Add another existing member as a project owner.
   * Enforces:
   * 1. Actor cannot add themselves as an owner.
   * 2. Project must exist.
   * 3. Actor must be an active owner.
   * 4. Target user must be an existing member of the project.
   * Invalidation: Evicts role/permission/detail caches for both owners.
   */
  async transferOwnership(
    projectId: string,
    actorId: string,
    newOwnerId: string,
  ): Promise<{
    message: string;
    previousOwner: ProjectMemberWithUser;
    newOwner: ProjectMemberWithUser;
  }> {
    if (actorId === newOwnerId) {
      throw new BadRequestException('User is already an owner');
    }

    const project = await this.memberRepo.findProject(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const currentMember = await this.memberRepo.findMember(projectId, actorId);
    if (!currentMember || !isOwner(currentMember.role)) {
      throw new ForbiddenException(
        'Only a project owner can add another owner',
      );
    }

    const targetMember = await this.memberRepo.findMember(
      projectId,
      newOwnerId,
    );
    if (!targetMember) {
      throw new NotFoundException(
        'Target user is not a member of this project',
      );
    }

    const result = await this.memberRepo.transferOwnership(
      projectId,
      actorId,
      newOwnerId,
    );

    await Promise.all([
      this.invalidateMemberCaches(projectId, actorId),
      this.invalidateMemberCaches(projectId, newOwnerId),
    ]);

    this.eventEmitter?.emit(
      'project.ownership_transferred',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'ownership_transferred',
        field: 'owner',
        oldValue: actorId,
        newValue: newOwnerId,
        actorId,
        projectId,
      }),
    );

    await this.identityFacade?.recordAudit({
      actorId,
      action: AUDIT_ACTIONS.PROJECT_OWNERSHIP_TRANSFERRED,
      outcome: AuditOutcome.success,
      severity: AuditSeverity.warning,
      projectId,
      targetType: 'user',
      targetId: newOwnerId,
      metadata: {
        previousOwnerId: actorId,
        newOwnerId,
      },
    });

    return {
      message: 'Project ownership transferred successfully',
      previousOwner: result.previousOwner,
      newOwner: result.newOwner,
    };
  }

  private assertActorCanManageOwnerBoundary(
    actorRole: Role | string | undefined,
    targetRole: Role | string,
  ): void {
    if (actorRole && actorRole !== Role.owner && targetRole === Role.owner) {
      throw new ForbiddenException(
        'Only project owners can assign, modify, or remove owners',
      );
    }
  }

  private async invalidateMemberCaches(
    projectId: string,
    userId: string,
    workItemIds: string[] = [],
  ): Promise<void> {
    if (!this.cache) return;
    try {
      await Promise.all([
        this.cache.del(AUTHZ_REDIS_KEYS.role(projectId, userId)),
        this.cache.del(AUTHZ_REDIS_KEYS.permissions(projectId, userId)),
        this.cache.del(AUTHZ_REDIS_KEYS.context(projectId, userId)),
        this.cache.del(CACHE_KEYS.detail(projectId)),
        this.cache.del(CACHE_KEYS.overview(projectId)),
        this.cache.del(CACHE_KEYS.userProjects(userId)),
        this.cache.del(WORK_ITEM_REDIS_KEYS.projectWorkItems(projectId)),
        ...workItemIds.map((id) =>
          this.cache!.del(WORK_ITEM_REDIS_KEYS.workItem(id)),
        ),
      ]);
    } catch (_err) {
      // Best effort cache invalidation
    }
  }
}

import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { randomBytes, createHash } from 'crypto';
import { InvitationRepository } from './invitation.repository';
import { CreateProjectInvitationDto } from './dto/create-invitation.dto';
import { Role, InvitationStatus } from '@prisma/client';
import type { AuthenticatedUser } from '@/modules/identity/identity.facade';
import { RedisCacheService } from '@/core';
import { CACHE_KEYS } from '../core/constants/cache.constant';
import { AUTHZ_REDIS_KEYS } from '@/modules/identity/authz';
import { sanitizeProjectSettingsForRole } from '../core/utils/permission.util';
import { getLinkSharing, toggleLinkSharing } from './link-sharing';

@Injectable()
export class InvitationService {
  constructor(
    private readonly repository: InvitationRepository,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  /**
   * Invalidates Redis caches for project and member when membership changes.
   */
  private async invalidateInvitationCaches(
    projectId: string,
    userId: string,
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
      ]);
    } catch (_err) {
      // Best effort cache invalidation
    }
  }

  /**
   * Helper to hash an invitation raw token using sha256.
   */
  private hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Resolves email for the authenticated user, fetching from database if omitted from token.
   */
  private async resolveUserEmail(
    user: AuthenticatedUser,
  ): Promise<string | null> {
    if (user?.email) return user.email;
    if (!user?.id) return null;
    const dbUser = await this.repository.findUserById(user.id);
    return dbUser?.email || null;
  }

  private sanitizeInvitationForResponse<
    T extends {
      tokenHash?: string;
      project?: { settings?: unknown } | null;
    },
  >(inv: T, role?: Role | null): Omit<T, 'tokenHash'> {
    const { tokenHash: _redacted, ...rest } = inv;
    if (rest.project) {
      return {
        ...rest,
        project: {
          ...rest.project,
          settings: sanitizeProjectSettingsForRole(rest.project.settings, role),
        },
      };
    }
    return rest;
  }

  /**
   * Get all incoming project invitations for the current logged in user
   * (invitations sent to the user to join external projects).
   */
  async getMyInvitations(user: AuthenticatedUser) {
    const userEmail = await this.resolveUserEmail(user);
    if (!userEmail) {
      return [];
    }

    const invitations = await this.repository.findPendingByEmail(userEmail);
    const inviterIds = Array.from(
      new Set(invitations.map((inv) => inv.invitedById)),
    );
    const inviters = await this.repository.findUsersByIds(inviterIds);
    const inviterMap = new Map(inviters.map((u) => [u.id, u]));

    return invitations.map((inv) => ({
      ...this.sanitizeInvitationForResponse(inv, null),
      inviter: inviterMap.get(inv.invitedById) || null,
    }));
  }

  /**
   * Accept an invitation to join a project.
   */
  async acceptInvitation(invitationId: string, user: AuthenticatedUser) {
    const invitation = await this.repository.findById(invitationId);
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }

    if (invitation.status !== InvitationStatus.pending) {
      throw new BadRequestException(
        `Invitation is already ${invitation.status}`,
      );
    }

    if (
      invitation.project?.deletedAt ||
      invitation.project?.isActive === false ||
      invitation.project?.isArchived === true
    ) {
      throw new ForbiddenException(
        'Cannot join an archived or inactive project',
      );
    }

    if (new Date() > invitation.expiresAt) {
      await this.repository.updateStatus(
        invitation.id,
        InvitationStatus.expired,
      );
      throw new BadRequestException('Invitation has expired');
    }

    // Verify email match (case-insensitive, mandatory lookup if user.email missing)
    const userEmail = await this.resolveUserEmail(user);
    if (
      !userEmail ||
      invitation.email.toLowerCase() !== userEmail.toLowerCase()
    ) {
      throw new ForbiddenException(
        'This invitation was sent to a different email address',
      );
    }

    // Only a verified account may accept (prevents claiming invites with an unverified email)
    if (!(await this.repository.isUserVerified(user.id))) {
      throw new ForbiddenException(
        'Verify your email address before accepting invitations',
      );
    }

    const existingMember = await this.repository.findMember(
      invitation.projectId,
      user.id,
    );

    // Status flip + membership creation are atomic and race-safe
    const accepted = await this.repository.acceptPendingInvitation(
      invitation,
      user.id,
    );
    if (!accepted) {
      throw new BadRequestException('Invitation is no longer pending');
    }

    // SSOT: Invalidate Redis caches so caller immediately sees their new permissions and project list
    await this.invalidateInvitationCaches(invitation.projectId, user.id);

    const grantedRole = existingMember?.role ?? invitation.role;
    return {
      message: 'Successfully joined project',
      projectId: invitation.projectId,
      spaceId: invitation.project?.space?.id ?? '',
      project: invitation.project
        ? {
            ...invitation.project,
            spaceId: invitation.project.space?.id ?? '',
            settings: sanitizeProjectSettingsForRole(
              invitation.project.settings,
              grantedRole,
            ),
          }
        : invitation.project,
    };
  }

  /**
   * Decline an invitation to join a project.
   */
  async declineInvitation(invitationId: string, user: AuthenticatedUser) {
    const invitation = await this.repository.findById(invitationId);
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }

    if (invitation.status !== InvitationStatus.pending) {
      throw new BadRequestException(
        `Invitation is already ${invitation.status}`,
      );
    }

    const userEmail = await this.resolveUserEmail(user);
    if (
      !userEmail ||
      invitation.email.toLowerCase() !== userEmail.toLowerCase()
    ) {
      throw new ForbiddenException('You cannot decline this invitation');
    }

    await this.repository.updateStatus(
      invitation.id,
      InvitationStatus.declined,
    );

    return {
      message: 'Invitation declined',
    };
  }

  /**
   * Join a project using an invite code (raw token, link sharing token, or identifier for pending invite).
   * Enforces Zero-Trust: Private projects strictly require an authentic invitation token.
   */
  async joinByCode(code: string, user: AuthenticatedUser) {
    const trimmed = code.trim();
    if (!trimmed) {
      throw new BadRequestException('Join code cannot be empty');
    }

    // 1. Only accept raw invitation tokens (never raw tokenHash from list endpoints)
    const hashed = this.hashToken(trimmed);
    const invitation = await this.repository.findByTokenHash(hashed);

    if (invitation) {
      return this.acceptInvitation(invitation.id, user);
    }

    // 2. Try finding project by active link sharing token
    const linkProject = await this.repository.findProjectByLinkToken(trimmed);
    if (linkProject) {
      if (!linkProject.isActive || linkProject.isArchived) {
        throw new ForbiddenException(
          'Cannot join an archived or inactive project',
        );
      }
      const settings = (
        linkProject.settings as {
          linkSharing?: {
            enabled?: boolean;
            editToken?: string;
            readOnlyToken?: string;
          };
        } | null
      )?.linkSharing;
      if (!settings || !settings.enabled) {
        throw new ForbiddenException(
          'Link sharing has been disabled for this project',
        );
      }

      const isEdit = settings.editToken === trimmed;
      const targetRole = isEdit ? Role.contributor : Role.reviewer;

      const existingMember = await this.repository.findMember(
        linkProject.id,
        user.id,
      );
      if (existingMember) {
        return {
          message: 'You are already a member of this project',
          projectId: linkProject.id,
          spaceId: linkProject.space?.id ?? '',
          project: {
            ...linkProject,
            spaceId: linkProject.space?.id ?? '',
            settings: sanitizeProjectSettingsForRole(
              linkProject.settings,
              existingMember.role,
            ),
          },
        };
      }

      await this.repository.addProjectMember(
        linkProject.id,
        user.id,
        targetRole,
      );
      await this.invalidateInvitationCaches(linkProject.id, user.id);

      return {
        message: isEdit
          ? 'Successfully joined project with edit access'
          : 'Successfully joined project with view-only access',
        projectId: linkProject.id,
        spaceId: linkProject.space?.id ?? '',
        project: {
          ...linkProject,
          spaceId: linkProject.space?.id ?? '',
          settings: sanitizeProjectSettingsForRole(
            linkProject.settings,
            targetRole,
          ),
        },
      };
    }

    // 3. Try finding project by identifier (e.g. "BIO", "DLGA") or ID
    const project = await this.repository.findProjectByIdOrIdentifier(trimmed);
    if (!project) {
      throw new NotFoundException('Project or invite code not found');
    }

    // Check if user is already a member
    const existing = await this.repository.findMember(project.id, user.id);
    if (existing) {
      return {
        message: 'You are already a member of this project',
        projectId: project.id,
        spaceId: project.space?.id ?? '',
        project: {
          ...project,
          spaceId: project.space?.id ?? '',
          settings: sanitizeProjectSettingsForRole(
            project.settings,
            existing.role,
          ),
        },
      };
    }

    // Check if there is a pending invite for this user on this project
    const userEmail = await this.resolveUserEmail(user);
    if (userEmail) {
      const pendingInvite = await this.repository.findPendingByProjectAndEmail(
        project.id,
        userEmail,
      );

      if (pendingInvite) {
        return this.acceptInvitation(pendingInvite.id, user);
      }
    }

    // Anti-BOLA / Zero-Trust Security Invariant:
    // Joining a project requires a pending invitation
    throw new ForbiddenException(
      'A valid invitation token is required to join this project',
    );
  }

  /**
   * Create an invitation for a specific project.
   * Enforces SSOT invariants:
   * 1. Cannot invite with owner role (ownership is via creation or transfer only).
   * 2. Cannot send invites for archived/deleted projects.
   * 3. Cannot invite self.
   * 4. Cannot invite a user who is already a member of the project.
   */
  async createInvitation(
    projectId: string,
    dto: CreateProjectInvitationDto,
    inviterId: string,
  ) {
    const project =
      await this.repository.findProjectByIdOrIdentifier(projectId);
    if (!project) {
      throw new NotFoundException('Project not found');
    }

    if (project.isActive === false || project.isArchived === true) {
      throw new BadRequestException(
        'Cannot send invitations for an archived or inactive project',
      );
    }

    const email = dto.email.trim().toLowerCase();

    // Prevent self-invitation
    const targetUser = await this.repository.findUserById(inviterId);
    if (
      targetUser &&
      targetUser.email &&
      targetUser.email.toLowerCase() === email
    ) {
      throw new BadRequestException('You cannot invite yourself');
    }

    // If the invited email already belongs to a registered user, ensure they are not already a member.
    // Unregistered emails are allowed (pre-registration invitation) and will match upon signup.
    const existingUser = await this.repository.findUserByEmail(email);
    if (existingUser) {
      const isMember = await this.repository.findMember(
        project.id,
        existingUser.id,
      );
      if (isMember) {
        throw new BadRequestException(
          'User is already a member of this project',
        );
      }
    }

    // Check if duplicate pending invite exists (using canonical project.id)
    const existingInvite = await this.repository.findPendingByProjectAndEmail(
      project.id,
      email,
    );

    if (existingInvite) {
      throw new BadRequestException(
        `A pending invitation has already been sent to ${email}`,
      );
    }

    // Generate cryptographically secure token
    const rawToken = randomBytes(24).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const invitation = await this.repository.create({
      projectId: project.id,
      email,
      role: dto.role || Role.contributor,
      tokenHash,
      invitedById: inviterId,
      expiresAt,
    });

    return {
      message: 'Invitation created',
      invitation: this.sanitizeInvitationForResponse(invitation, Role.owner),
      token: rawToken,
    };
  }

  /**
   * Get all invitations for a project (Owner / Admin view).
   */
  async getProjectInvitations(projectId: string) {
    const invitations = await this.repository.findByProjectId(projectId);
    const inviterIds = Array.from(
      new Set(invitations.map((inv) => inv.invitedById)),
    );
    const inviters = await this.repository.findUsersByIds(inviterIds);
    const inviterMap = new Map(inviters.map((u) => [u.id, u]));

    return invitations.map((inv) => ({
      ...this.sanitizeInvitationForResponse(inv, Role.owner),
      inviter: inviterMap.get(inv.invitedById) || null,
    }));
  }

  /**
   * Revoke an invitation.
   */
  async revokeInvitation(projectId: string, invitationId: string) {
    // projectId may be a UUID or a project identifier
    const project =
      await this.repository.findProjectByIdOrIdentifier(projectId);
    const invitation = await this.repository.findById(invitationId);
    if (!project || !invitation || invitation.projectId !== project.id) {
      throw new NotFoundException('Invitation not found in this project');
    }

    if (invitation.status !== InvitationStatus.pending) {
      throw new BadRequestException(
        `Invitation is already ${invitation.status}`,
      );
    }

    await this.repository.updateStatus(invitationId, InvitationStatus.revoked);

    return {
      message: 'Invitation revoked successfully',
    };
  }

  async getLinkSharing(projectId: string) {
    return getLinkSharing(this.repository, projectId);
  }

  /**
   * Toggle link sharing on or off, optionally regenerating tokens.
   */
  async toggleLinkSharing(
    projectId: string,
    enabled: boolean,
    regenerate: boolean = false,
  ) {
    return toggleLinkSharing(
      this.repository,
      this.cache,
      projectId,
      enabled,
      regenerate,
    );
  }
}

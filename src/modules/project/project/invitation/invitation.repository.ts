import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { Role, InvitationStatus, Prisma } from '@prisma/client';
import { isUuid } from '@/core';

const USER_SELECT = {
  id: true,
  email: true,
  profile: {
    select: {
      name: true,
      avatar: true,
    },
  },
} as const;

function mapUser<
  T extends {
    id: string;
    email: string | null;
    profile?: { name: string; avatar: string | null } | null;
  },
>(user: T) {
  return {
    id: user.id,
    email: user.email,
    name: user.profile?.name ?? 'User',
    avatar: user.profile?.avatar ?? null,
  };
}

const PROJECT_SELECT = {
  id: true,
  name: true,
  identifier: true,
  avatar: true,
  description: true,
  isActive: true,
  isArchived: true,
  deletedAt: true,
  settings: true,
  space: { select: { id: true } },
} as const;

@Injectable()
export class InvitationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Find all active/pending invitations for a given user email.
   */
  async findPendingByEmail(email: string) {
    const normalizedEmail = email.trim().toLowerCase();

    return this.prisma.projectInvitation.findMany({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
        status: InvitationStatus.pending,
        expiresAt: { gt: new Date() },
      },
      include: {
        project: { select: PROJECT_SELECT },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Find invitation by primary key ID.
   */
  async findById(id: string) {
    if (!isUuid(id)) return null;

    return this.prisma.projectInvitation.findUnique({
      where: { id },
      include: {
        project: { select: PROJECT_SELECT },
      },
    });
  }

  /**
   * Find invitation by token hash.
   */
  async findByTokenHash(tokenHash: string) {
    return this.prisma.projectInvitation.findUnique({
      where: { tokenHash },
      include: {
        project: { select: PROJECT_SELECT },
      },
    });
  }

  /**
   * Find pending invitation for a specific project & email.
   */
  async findPendingByProjectAndEmail(projectId: string, email: string) {
    if (!isUuid(projectId)) return null;
    const normalizedEmail = email.trim().toLowerCase();

    return this.prisma.projectInvitation.findFirst({
      where: {
        projectId,
        email: { equals: normalizedEmail, mode: 'insensitive' },
        status: InvitationStatus.pending,
        expiresAt: { gt: new Date() },
      },
      include: {
        project: { select: PROJECT_SELECT },
      },
    });
  }

  /**
   * Find all invitations belonging to a project.
   */
  async findByProjectId(projectId: string) {
    if (!isUuid(projectId)) return [];

    return this.prisma.projectInvitation.findMany({
      where: { projectId },
      include: {
        project: { select: PROJECT_SELECT },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Create a new project invitation.
   */
  async create(data: {
    projectId: string;
    email: string;
    role: Role;
    tokenHash: string;
    invitedById: string;
    expiresAt: Date;
  }) {
    return this.prisma.projectInvitation.create({
      data: {
        projectId: data.projectId,
        email: data.email.trim().toLowerCase(),
        role: data.role,
        tokenHash: data.tokenHash,
        invitedById: data.invitedById,
        status: InvitationStatus.pending,
        expiresAt: data.expiresAt,
      },
      include: {
        project: { select: PROJECT_SELECT },
      },
    });
  }

  /**
   * Update invitation status.
   */
  async updateStatus(id: string, status: InvitationStatus) {
    if (!isUuid(id)) return null;

    return this.prisma.projectInvitation.update({
      where: { id },
      data: { status },
      include: {
        project: { select: PROJECT_SELECT },
      },
    });
  }

  /**
   * Delete an invitation.
   */
  async delete(id: string) {
    if (!isUuid(id)) return null;

    return this.prisma.projectInvitation.delete({
      where: { id },
    });
  }

  /**
   * Fetch inviter user profile by ID.
   */
  async findUserById(userId: string) {
    if (!isUuid(userId)) return null;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: USER_SELECT,
    });
    return user ? mapUser(user) : null;
  }

  /**
   * Fetch user profile by email (case-insensitive).
   */
  async findUserByEmail(email: string) {
    if (!email) return null;
    const normalizedEmail = email.trim().toLowerCase();

    const user = await this.prisma.user.findFirst({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
        deletedAt: null,
      },
      select: USER_SELECT,
    });
    return user ? mapUser(user) : null;
  }

  /**
   * Fetch multiple users by IDs.
   */
  async findUsersByIds(userIds: string[]) {
    const validIds = userIds.filter(isUuid);
    if (validIds.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: validIds } },
      select: USER_SELECT,
    });
    return users.map(mapUser);
  }

  /**
   * Find project by ID or unique identifier.
   */
  async findProjectByIdOrIdentifier(idOrIdentifier: string) {
    const normalized = idOrIdentifier.trim();

    if (isUuid(normalized)) {
      return this.prisma.project.findFirst({
        where: { id: normalized, deletedAt: null },
        select: PROJECT_SELECT,
      });
    }

    return this.prisma.project.findFirst({
      where: {
        identifier: { equals: normalized, mode: 'insensitive' },
        deletedAt: null,
      },
      select: PROJECT_SELECT,
    });
  }

  /**
   * Check if a user is already a member of a project.
   */
  async findMember(projectId: string, userId: string) {
    if (!isUuid(projectId) || !isUuid(userId)) return null;

    return this.prisma.projectMember.findUnique({
      where: {
        projectId_userId: {
          projectId,
          userId,
        },
      },
    });
  }

  /**
   * Add a member to a project.
   */
  async addProjectMember(projectId: string, userId: string, role: Role) {
    return this.prisma.projectMember.create({
      data: {
        projectId,
        userId,
        role,
      },
    });
  }

  /**
   * Whether the user's account is verified (status 'active').
   */
  async isUserVerified(userId: string): Promise<boolean> {
    if (!isUuid(userId)) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    return user?.status === 'active';
  }

  /**
   * Atomically accept a pending invitation and add the member in ONE transaction.
   * Returns false if the invitation was no longer pending (lost a race).
   */
  async acceptPendingInvitation(
    invitation: { id: string; projectId: string; role: Role },
    userId: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.projectInvitation.updateMany({
        where: { id: invitation.id, status: InvitationStatus.pending },
        data: { status: InvitationStatus.accepted },
      });
      if (count === 0) return false;
      await tx.projectMember.upsert({
        where: {
          projectId_userId: { projectId: invitation.projectId, userId },
        },
        update: {},
        create: {
          projectId: invitation.projectId,
          userId,
          role: invitation.role,
        },
      });
      return true;
    });
  }

  /**
   * Update project settings (e.g. for link sharing).
   */
  async updateProjectSettings(
    projectId: string,
    settings: Prisma.InputJsonValue,
  ) {
    return this.prisma.project.update({
      where: { id: projectId },
      data: { settings },
      select: PROJECT_SELECT,
    });
  }

  /**
   * Find an active project by link sharing token (edit or view-only).
   */
  async findProjectByLinkToken(token: string) {
    if (!token) return null;
    const cleanToken = token.trim();
    if (!cleanToken) return null;

    const projects = await this.prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        identifier: string;
        avatar: string | null;
        description: string | null;
        is_active: boolean;
        is_archived: boolean;
        settings: Record<string, unknown> | null;
        space_id: string | null;
      }>
    >`
      SELECT p.id, p.name, p.identifier, p.avatar, p.description,
        p.is_active, p.is_archived, p.settings, s.id AS space_id
      FROM projects p
      LEFT JOIN spaces s ON s.project_id = p.id
      WHERE deleted_at IS NULL
        AND is_active = true
        AND is_archived = false
        AND (
          settings->'linkSharing'->>'editToken' = ${cleanToken}
          OR settings->'linkSharing'->>'readOnlyToken' = ${cleanToken}
        )
      LIMIT 1
    `;

    if (!projects || projects.length === 0) return null;
    const p = projects[0];
    return {
      id: p.id,
      name: p.name,
      identifier: p.identifier,
      avatar: p.avatar,
      description: p.description,
      isActive: p.is_active,
      isArchived: p.is_archived,
      settings: p.settings,
      space: p.space_id ? { id: p.space_id } : null,
    };
  }
}

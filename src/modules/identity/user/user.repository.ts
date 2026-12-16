/**
 * User Data Access Repository
 * Encapsulates all Prisma database operations for users, credentials,
 * personal preferences, cross-resource entity search, and dashboard metrics.
 */
import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { AuthProvider, Prisma, ThemePreference, User } from '@prisma/client';
import {
  OwnedProjectInfo,
  UpdateUserSettingsInput,
  UserSettingsEntity,
  UserStatsResult,
  UserWithProfile,
} from './types/user.type';
import {
  formatBytes,
  mergeAndEncryptEditorConfig,
  sanitizeEditorConfigForClient,
} from './utils/user.util';

import { isUuid } from '@/core';

@Injectable()
export class UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ─── 1. User Queries & Identity Management ──────────────────────────────────

  /**
   * Find a user by UUID.
   */
  async findById(id: string): Promise<UserWithProfile | null> {
    if (!id || !isUuid(id)) return null;
    return this.prisma.user.findUnique({
      where: { id },
      include: { profile: true },
    });
  }

  /**
   * Find a user by email address (case-insensitive).
   */
  async findByEmail(email: string): Promise<UserWithProfile | null> {
    if (!email) return null;
    return this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: { profile: true },
    });
  }

  /**
   * Create a new local authentication user.
   */
  async createWithLocalAuth(data: {
    email: string;
    passwordHash: string;
    name: string;
    avatar?: string;
  }): Promise<UserWithProfile> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: data.email.toLowerCase().trim(),
          password: data.passwordHash,
          status:
            process.env.REQUIRE_EMAIL_VERIFICATION === 'true'
              ? 'pending_verification'
              : 'active',
          settings: {
            create: {},
          },
          profile: {
            create: {
              name: data.name,
              avatar: data.avatar ?? null,
            },
          },
        },
        include: { profile: true },
      });
      await tx.space.upsert({
        where: { id: user.id },
        create: {
          id: user.id,
          type: 'personal',
          ownerUserId: user.id,
        },
        update: {},
      });
      return user;
    });
  }

  /**
   * Update basic profile fields (name, avatar, and academic metadata).
   */
  async updateProfile(
    id: string,
    data: {
      name?: string;
      avatar?: string | null;
      institution?: string | null;
    },
  ): Promise<UserWithProfile> {
    await this.prisma.userProfile.upsert({
      where: { userId: id },
      create: {
        userId: id,
        name: data.name ?? 'User',
        avatar: data.avatar ?? null,
        institution: data.institution ?? null,
      },
      update: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.avatar !== undefined ? { avatar: data.avatar } : {}),
        ...(data.institution !== undefined
          ? { institution: data.institution }
          : {}),
      },
    });

    const user = await this.findById(id);
    if (!user) throw new Error('User not found');
    return user;
  }

  /**
   * Generic user update method for account administration.
   */
  async updateUser(id: string, data: Prisma.UserUpdateInput): Promise<User> {
    return this.prisma.user.update({
      where: { id },
      data,
    });
  }

  /**
   * Soft-delete a user account (delegates to deactivateAccount).
   */
  async softDelete(id: string): Promise<void> {
    return this.deactivateAccount(id);
  }

  /**
   * Deactivate and anonymize user account (GDPR Purpose-Based Selective Erasure).
   * - Frees the real email by mutating it to anonymized_<id>@deleted.flux
   * - Wipes password hash and unlinks third-party OAuth accounts
   * - Sets deletedAt timestamp and deactivated status
   * - Revokes all active refresh tokens
   * - Preserves academic research contributions and historical author identity
   */
  async deactivateAccount(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // 1. Delete third-party federated OAuth accounts
      await tx.userAccount.deleteMany({
        where: { userId: id },
      });

      // 2. Anonymize user profile
      await tx.userProfile.updateMany({
        where: { userId: id },
        data: {
          name: 'Deactivated User',
          avatar: null,
          institution: null,
        },
      });

      // 3. Anonymize email and clear password
      await tx.user.update({
        where: { id },
        data: {
          email: `anonymized_${id}@deleted.flux`,
          password: null,
          deletedAt: new Date(),
          status: 'deactivated',
        },
      });

      // 4. Revoke all active refresh tokens
      await tx.refreshToken.updateMany({
        where: {
          userId: id,
          isRevoked: false,
        },
        data: {
          isRevoked: true,
          revokedAt: new Date(),
        },
      });
    });
  }

  /**
   * Revoke all active refresh tokens for a user.
   */
  async revokeAllUserRefreshTokens(userId: string): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        isRevoked: false,
      },
      data: {
        isRevoked: true,
        revokedAt: new Date(),
      },
    });
    return result.count;
  }

  /**
   * Search users across the platform by name or email.
   */
  async searchUsers(
    query: string,
    excludeUserId?: string,
    projectId?: string,
  ): Promise<
    Array<{
      id: string;
      name: string;
      email: string;
      avatar: string | null;
      status: User['status'];
    }>
  > {
    const cleanQuery = query?.trim() ?? '';

    const users = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        ...(projectId ? { projectMembers: { some: { projectId } } } : {}),
        AND: [
          excludeUserId ? { id: { not: excludeUserId } } : {},
          cleanQuery
            ? {
                OR: [
                  {
                    profile: {
                      name: { contains: cleanQuery, mode: 'insensitive' },
                    },
                  },
                  { email: { contains: cleanQuery, mode: 'insensitive' } },
                ],
              }
            : {},
        ],
      },
      select: {
        id: true,
        email: true,
        status: true,
        profile: {
          select: {
            name: true,
            avatar: true,
          },
        },
      },
      take: 20,
    });

    return users.map((u) => ({
      id: u.id,
      email: u.email,
      status: u.status,
      name: u.profile?.name ?? 'User',
      avatar: u.profile?.avatar ?? null,
    }));
  }

  /**
   * Find all non-deleted projects where the user is an owner,
   * including the total member count and archive status.
   */
  async findOwnedProjects(userId: string): Promise<OwnedProjectInfo[]> {
    if (!userId || !isUuid(userId)) return [];

    const memberships = await this.prisma.projectMember.findMany({
      where: {
        userId,
        role: 'owner',
        project: {
          deletedAt: null,
        },
      },
      select: {
        project: {
          select: {
            id: true,
            name: true,
            identifier: true,
            isArchived: true,
            _count: {
              select: {
                members: true,
              },
            },
          },
        },
      },
    });

    return memberships.map((m) => ({
      id: m.project.id,
      name: m.project.name,
      identifier: m.project.identifier,
      isArchived: m.project.isArchived,
      memberCount: m.project._count.members,
    }));
  }

  /**
   * Bulk archive projects by IDs.
   */
  async archiveProjects(projectIds: string[]): Promise<number> {
    const validIds = projectIds.filter((id) => isUuid(id));
    if (validIds.length === 0) return 0;

    const result = await this.prisma.project.updateMany({
      where: {
        id: { in: validIds },
        deletedAt: null,
      },
      data: {
        isArchived: true,
        archivedAt: new Date(),
      },
    });

    return result.count;
  }

  // ─── 2. Personal Preferences & Settings ─────────────────────────────────────

  /**
   * Retrieve personal settings and preferences.
   */
  async getUserSettings(userId: string): Promise<UserSettingsEntity> {
    let settings = await this.prisma.userSettings.findUnique({
      where: { userId },
    });

    if (!settings) {
      settings = await this.prisma.userSettings.create({
        data: { userId },
      });
    }

    return {
      theme: settings.theme,
      locale: settings.locale,
      editorConfig: sanitizeEditorConfigForClient(settings.editorConfig ?? {}),
      preferences: settings.preferences ?? {},
    };
  }

  /**
   * Update personal preferences and configuration.
   */
  async updateUserSettings(
    userId: string,
    settings: UpdateUserSettingsInput,
  ): Promise<UserSettingsEntity> {
    const existing = await this.prisma.userSettings.findUnique({
      where: { userId },
    });

    const isPlainJsonObject = (
      val: unknown,
    ): val is Record<string, Prisma.InputJsonValue> =>
      Boolean(val) && typeof val === 'object' && !Array.isArray(val);

    const mergePreferences = (
      base: Prisma.JsonValue | null | undefined,
      patch: Prisma.InputJsonValue | undefined,
    ): Prisma.InputJsonValue | undefined => {
      if (patch === undefined) return undefined;
      const rawBase: unknown = base;
      const rawPatch: unknown = patch;
      const emptyObj: Record<string, Prisma.InputJsonValue> = {};
      const baseObj: Record<string, Prisma.InputJsonValue> = isPlainJsonObject(
        rawBase,
      )
        ? rawBase
        : emptyObj;
      if (isPlainJsonObject(rawPatch)) {
        const merged: Record<string, Prisma.InputJsonValue> = { ...baseObj };
        for (const [key, patchVal] of Object.entries(rawPatch)) {
          const existingVal: unknown = baseObj[key];
          const nextVal: unknown = patchVal;
          merged[key] =
            isPlainJsonObject(existingVal) && isPlainJsonObject(nextVal)
              ? { ...existingVal, ...nextVal }
              : patchVal;
        }
        return merged;
      }
      return patch;
    };

    if (!existing) {
      const nextEditorConfig =
        settings.editorConfig !== undefined
          ? mergeAndEncryptEditorConfig({}, settings.editorConfig)
          : {};
      const nextPreferences = mergePreferences({}, settings.preferences) ?? {};
      const created = await this.prisma.userSettings.create({
        data: {
          userId,
          theme: (settings.theme as ThemePreference) || ThemePreference.system,
          locale: settings.locale || 'en',
          editorConfig: nextEditorConfig,
          preferences: nextPreferences,
        },
      });
      return {
        theme: created.theme,
        locale: created.locale,
        editorConfig: sanitizeEditorConfigForClient(created.editorConfig ?? {}),
        preferences: created.preferences ?? {},
      };
    }

    const mergedEditorConfig =
      settings.editorConfig !== undefined
        ? mergeAndEncryptEditorConfig(
            existing.editorConfig ?? {},
            settings.editorConfig,
          )
        : undefined;

    const mergedPreferences = mergePreferences(
      existing.preferences,
      settings.preferences,
    );

    const updated = await this.prisma.userSettings.update({
      where: { userId },
      data: {
        ...(settings.theme ? { theme: settings.theme } : {}),
        ...(settings.locale ? { locale: settings.locale } : {}),
        ...(mergedEditorConfig !== undefined
          ? { editorConfig: mergedEditorConfig }
          : {}),
        ...(mergedPreferences !== undefined
          ? { preferences: mergedPreferences }
          : {}),
      },
    });

    return {
      theme: updated.theme,
      locale: updated.locale,
      editorConfig: sanitizeEditorConfigForClient(updated.editorConfig ?? {}),
      preferences: updated.preferences ?? {},
    };
  }

  // ─── 3. Cross-Resource Entity Search (Stubs for Microservice Isolation) ──────

  async searchProjects(
    userId: string,
    query: string,
  ): Promise<
    Array<{ id: string; name: string; avatar: string | null; updatedAt: Date }>
  > {
    try {
      return await this.prisma.project.findMany({
        where: {
          deletedAt: null,
          members: { some: { userId } },
          name: { contains: query, mode: 'insensitive' },
        },
        select: { id: true, name: true, avatar: true, updatedAt: true },
        take: 10,
      });
    } catch {
      return [];
    }
  }

  async searchWorkItems(
    userId: string,
    query: string,
  ): Promise<
    Array<{
      id: string;
      title: string;
      identifier: string;
      projectId: string;
      project?: { name: string };
      updatedAt: Date;
    }>
  > {
    try {
      const items = await this.prisma.workItem.findMany({
        where: {
          deletedAt: null,
          space: {
            project: { members: { some: { userId } }, deletedAt: null },
          },
          OR: [
            { title: { contains: query, mode: 'insensitive' } },
            { identifier: { contains: query, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          title: true,
          identifier: true,
          spaceId: true,
          space: { select: { project: { select: { name: true } } } },
          updatedAt: true,
        },
        take: 10,
      });
      return items.map((i) => ({
        id: i.id,
        title: i.title,
        identifier: i.identifier || '',
        projectId: i.spaceId,
        project: i.space?.project ?? undefined,
        updatedAt: i.updatedAt,
      }));
    } catch {
      return [];
    }
  }

  async searchPapers(
    userId: string,
    query: string,
  ): Promise<Array<{ id: string; title: string; updatedAt: Date }>> {
    try {
      return await this.prisma.libraryItem.findMany({
        where: {
          spaceId: userId,
          deletedAt: null,
          title: { contains: query, mode: 'insensitive' },
        },
        select: { id: true, title: true, updatedAt: true },
        take: 10,
      });
    } catch {
      return [];
    }
  }

  async searchPages(
    userId: string,
    query: string,
  ): Promise<
    Array<{
      id: string;
      title: string;
      projectId: string;
      project?: { name: string };
      updatedAt: Date;
    }>
  > {
    try {
      const userProjects = await this.prisma.projectMember.findMany({
        where: { userId },
        select: { projectId: true, project: { select: { name: true } } },
      });
      if (!userProjects.length) return [];

      const projectMap = new Map<string, string>();
      userProjects.forEach((up) => {
        if (up.project?.name) projectMap.set(up.projectId, up.project.name);
      });
      const projectIds = userProjects.map((up) => up.projectId);

      const docs = await this.prisma.pageDoc.findMany({
        where: {
          deletedAt: null,
          spaceId: { in: projectIds },
          OR: [
            { lastKnownPath: { contains: query, mode: 'insensitive' } },
            { node: { path: { contains: query, mode: 'insensitive' } } },
          ],
        },
        select: {
          id: true,
          lastKnownPath: true,
          spaceId: true,
          updatedAt: true,
          node: { select: { path: true } },
        },
        take: 10,
      });
      return docs.map((doc) => ({
        id: doc.id,
        title: doc.node?.path || doc.lastKnownPath,
        projectId: doc.spaceId,
        project: projectMap.has(doc.spaceId)
          ? { name: projectMap.get(doc.spaceId)! }
          : undefined,
        updatedAt: doc.updatedAt,
      }));
    } catch {
      return [];
    }
  }

  async searchFiles(
    userId: string,
    query: string,
  ): Promise<
    Array<{
      id: string;
      filename: string;
      mimeType: string;
      size: number;
      isFolder: boolean;
      updatedAt: Date;
    }>
  > {
    try {
      const files = await this.prisma.fileNode.findMany({
        where: {
          spaceId: userId,
          deletedAt: null,
          filename: { contains: query, mode: 'insensitive' },
        },
        select: {
          id: true,
          filename: true,
          mimeType: true,
          size: true,
          isFolder: true,
          updatedAt: true,
        },
        take: 10,
      });
      return files.map((f) => ({
        ...f,
        size: Number(f.size),
      }));
    } catch {
      return [];
    }
  }

  async searchStickies(
    userId: string,
    query: string,
  ): Promise<
    Array<{
      id: string;
      title: string;
      content: string;
      color: string;
      updatedAt: Date;
    }>
  > {
    try {
      const stickies = await this.prisma.sticky.findMany({
        where: {
          userId,
          deletedAt: null,
          OR: [
            { title: { contains: query, mode: 'insensitive' } },
            { content: { contains: query, mode: 'insensitive' } },
          ],
        },
        select: {
          id: true,
          title: true,
          content: true,
          color: true,
          updatedAt: true,
        },
        take: 10,
      });
      return stickies.map((s) => ({
        ...s,
        title: s.title || 'Untitled Sticky',
      }));
    } catch {
      return [];
    }
  }

  // ─── 4. Resource Statistics & Dashboard Metrics ─────────────────────────────

  private static readonly DEFAULT_FREE_STORAGE_QUOTA_BYTES =
    5 * 1024 * 1024 * 1024;

  getUserStats(_userId: string): Promise<UserStatsResult> {
    const plan = 'free';
    const storageQuotaBytes = UserRepository.DEFAULT_FREE_STORAGE_QUOTA_BYTES;

    return Promise.resolve({
      projectsCount: 0,
      filesCount: 0,
      storageUsedBytes: 0,
      storageQuotaBytes,
      storageUsedFormatted: formatBytes(0),
      stickiesCount: 0,
      workItemsCount: 0,
      plan,
    });
  }

  // ─── 5. Federated Accounts & OAuth ──────────────────────────────────────────

  async findByProviderSubject(
    provider: AuthProvider,
    subjectId: string,
  ): Promise<{
    id: string;
    userId: string;
    provider: AuthProvider;
    providerSubjectId: string;
    email: string | null;
    profileData: unknown;
    user: User & { profile?: { name: string; avatar: string | null } | null };
  } | null> {
    return this.prisma.userAccount.findUnique({
      where: {
        provider_providerSubjectId: {
          provider,
          providerSubjectId: subjectId,
        },
      },
      include: {
        user: {
          include: {
            profile: {
              select: {
                name: true,
                avatar: true,
              },
            },
          },
        },
      },
    });
  }

  async findAccountsByUserId(userId: string) {
    return this.prisma.userAccount.findMany({
      where: { userId },
      select: {
        id: true,
        userId: true,
        provider: true,
        providerSubjectId: true,
        email: true,
      },
    });
  }

  async linkAccount(data: {
    userId: string;
    provider: AuthProvider;
    providerSubjectId: string;
    email?: string;
    profileData?: Record<string, unknown>;
  }) {
    return this.prisma.userAccount.upsert({
      where: {
        provider_providerSubjectId: {
          provider: data.provider,
          providerSubjectId: data.providerSubjectId,
        },
      },
      create: {
        userId: data.userId,
        provider: data.provider,
        providerSubjectId: data.providerSubjectId,
        email: data.email ?? null,
        profileData:
          (data.profileData as Prisma.InputJsonValue) ?? Prisma.JsonNull,
      },
      update: {
        userId: data.userId,
        email: data.email ?? null,
        profileData: (data.profileData as Prisma.InputJsonValue) ?? undefined,
      },
    });
  }

  async unlinkAccount(userId: string, provider: AuthProvider): Promise<void> {
    await this.prisma.userAccount.deleteMany({
      where: {
        userId,
        provider,
      },
    });
  }
}

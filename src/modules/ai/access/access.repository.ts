import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { resolveDecryptedLlmOverride } from '@/modules/identity/user/utils/user.util';
import { Role } from '@/modules/identity/authz';
import { isValidUuid } from './domain/scope.mapper';
import type {
  ChatOwnershipRecord,
  DocumentAccessScope,
  LlmOverridePayload,
  PageLookupRecord,
  ProjectMemberRole,
  SpaceRecord,
  UserProfileContext,
} from './types/access.type';

const VALID_PROJECT_ROLES = new Set<string>(Object.values(Role));

function normalizeProjectRole(raw: unknown): ProjectMemberRole | null {
  if (typeof raw === 'string' && VALID_PROJECT_ROLES.has(raw)) {
    return raw as ProjectMemberRole;
  }
  return null;
}

function buildScopeOwnershipFilter(scope: DocumentAccessScope) {
  const isPersonalScope = scope.isPersonalScope ?? false;
  const ownershipFilter = isPersonalScope
    ? { OR: [{ spaceId: scope.spaceId }, { createdById: scope.userId }] }
    : { spaceId: scope.spaceId };
  return { isPersonalScope, ownershipFilter };
}

function matchesScopedRecord(
  record: {
    spaceId?: string | null;
    createdById?: string | null;
    deletedAt?: Date | string | null;
  },
  scope: DocumentAccessScope,
  isPersonalScope: boolean,
): boolean {
  if (record.deletedAt !== undefined && record.deletedAt !== null) {
    return false;
  }
  const hasScopeMetadata =
    record.spaceId !== undefined || record.createdById !== undefined;
  if (!hasScopeMetadata) {
    return true;
  }
  if (record.spaceId === scope.spaceId) {
    return true;
  }
  return Boolean(isPersonalScope && record.createdById === scope.userId);
}

@Injectable()
export class AccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPersonalSpace(userId: string): Promise<{ id: string } | null> {
    if (!this.prisma.space?.findFirst) return null;
    return this.prisma.space.findFirst({
      where: {
        ownerUserId: userId,
        type: 'personal',
      },
      select: { id: true },
    });
  }

  /** Personal scope is a real Space, never a user id alias. */
  async ensurePersonalSpace(userId: string): Promise<{ id: string }> {
    const existing = await this.findPersonalSpace(userId);
    if (existing) return existing;
    if (!this.prisma.space?.upsert) {
      throw new Error('Personal space provisioning is unavailable');
    }
    return this.prisma.space.upsert({
      where: { id: userId },
      create: { id: userId, type: 'personal', ownerUserId: userId },
      update: {},
      select: { id: true },
    });
  }

  async findSpaceByIdOrProjectId(alias: string): Promise<SpaceRecord | null> {
    if (!this.prisma.space?.findFirst || !isValidUuid(alias)) return null;
    return this.prisma.space.findFirst({
      where: { OR: [{ id: alias }, { projectId: alias }] },
      select: {
        id: true,
        type: true,
        ownerUserId: true,
        projectId: true,
      },
    });
  }

  async findAccessibleProject(
    aliasOrId: string,
    userId: string,
  ): Promise<{
    id: string;
    spaceId: string | null;
    role: ProjectMemberRole | null;
  } | null> {
    if (!this.prisma.project?.findFirst) return null;
    const isUuid = isValidUuid(aliasOrId);
    const project = await this.prisma.project.findFirst({
      where: {
        OR: [...(isUuid ? [{ id: aliasOrId }] : []), { identifier: aliasOrId }],
        deletedAt: null,
        AND: [
          {
            OR: [{ createdById: userId }, { members: { some: { userId } } }],
          },
        ],
      },
      select: {
        id: true,
        createdById: true,
        space: { select: { id: true } },
        members: {
          where: { userId },
          select: { role: true },
          take: 1,
        },
      },
    });

    if (!project) return null;
    const role: ProjectMemberRole | null =
      project.createdById === userId
        ? Role.OWNER
        : normalizeProjectRole(project.members?.[0]?.role);
    return {
      id: project.id,
      spaceId: project.space?.id ?? null,
      role,
    };
  }

  async findChatOwnership(chatId: string): Promise<ChatOwnershipRecord | null> {
    if (!this.prisma.aiChat?.findFirst) return null;
    const chat = await this.prisma.aiChat.findFirst({
      where: { id: chatId },
      select: { id: true, createdById: true, spaceId: true, title: true },
    });
    if (!chat) return null;
    return {
      id: chat.id,
      createdById: chat.createdById,
      spaceId: chat.spaceId,
      title: chat.title ?? 'New Chat',
    };
  }

  hasPageLookup(): boolean {
    return Boolean(this.prisma.page || this.prisma.pageDoc);
  }

  async findPageOrDoc(pageId: string): Promise<PageLookupRecord | null> {
    const page = this.prisma.page?.findFirst
      ? await this.prisma.page.findFirst({
          where: { id: pageId, deletedAt: null },
          select: { id: true, title: true, spaceId: true },
        })
      : null;

    if (page) {
      return {
        canonicalPageId: page.id,
        spaceId: page.spaceId,
        titleHint: page.title ?? null,
      };
    }

    const doc = this.prisma.pageDoc?.findFirst
      ? await this.prisma.pageDoc.findFirst({
          where: { id: pageId, deletedAt: null },
          select: {
            id: true,
            pageId: true,
            spaceId: true,
            lastKnownPath: true,
            node: { select: { path: true } },
          },
        })
      : null;

    if (!doc) return null;

    return {
      canonicalPageId: doc.pageId || doc.id,
      spaceId: doc.spaceId,
      titleHint: doc.node?.path || doc.lastKnownPath || null,
    };
  }

  async findStorageFilesMetadata(
    ids: string[],
    scope: DocumentAccessScope,
  ): Promise<
    Array<{
      id: string;
      blobId?: string | null;
      filename?: string | null;
      createdById?: string | null;
      metadata: unknown;
    }>
  > {
    if (!ids.length || !this.prisma.fileNode?.findMany) return [];
    const { isPersonalScope, ownershipFilter } =
      buildScopeOwnershipFilter(scope);

    const rows = await this.prisma.fileNode.findMany({
      where: {
        id: { in: ids },
        deletedAt: null,
        ...ownershipFilter,
      },
      select: {
        id: true,
        blobId: true,
        filename: true,
        metadata: true,
        spaceId: true,
        createdById: true,
        deletedAt: true,
      },
    });
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((row) => matchesScopedRecord(row, scope, isPersonalScope))
      .map((row) => ({
        id: row.id,
        blobId: row.blobId ?? null,
        filename: row.filename ?? null,
        createdById: row.createdById ?? null,
        metadata: row.metadata,
      }));
  }

  async findLibraryItemsWithAttachments(
    ids: string[],
    scope: DocumentAccessScope,
  ) {
    if (!ids.length || !this.prisma.libraryItem?.findMany) return [];
    const { isPersonalScope, ownershipFilter } =
      buildScopeOwnershipFilter(scope);

    const rows = await this.prisma.libraryItem.findMany({
      where: {
        id: { in: ids },
        deletedAt: null,
        ...ownershipFilter,
      },
      include: {
        attachments: {
          where: { deletedAt: null },
          select: { fileId: true, metadata: true, attachmentType: true },
        },
      },
    });
    if (!Array.isArray(rows)) return [];
    return rows.filter((row) =>
      matchesScopedRecord(row, scope, isPersonalScope),
    );
  }

  async findLibraryItemDetail(itemId: string) {
    if (!this.prisma.libraryItem?.findFirst) return null;
    return this.prisma.libraryItem.findFirst({
      where: { id: itemId, deletedAt: null },
      include: {
        contributors: { orderBy: { orderIndex: 'asc' } },
        attachments: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  async findStorageFileDetail(fileId: string, userId: string) {
    if (!this.prisma.fileNode?.findFirst) return null;
    return this.prisma.fileNode.findFirst({
      where: { id: fileId, deletedAt: null },
      include: {
        sharedWith: { where: { userId } },
      },
    });
  }

  async findAttachmentParentItemId(
    attachmentId: string,
  ): Promise<string | null> {
    if (!this.prisma.attachment?.findFirst) return null;
    const att = await this.prisma.attachment.findFirst({
      where: { id: attachmentId, deletedAt: null },
      select: { itemId: true },
    });
    return att?.itemId ?? null;
  }

  async isProjectMember(projectId: string, userId: string): Promise<boolean> {
    if (!this.prisma.projectMember?.findFirst) return false;
    const member = await this.prisma.projectMember.findFirst({
      where: { projectId, userId },
      select: { userId: true },
    });
    return member !== null;
  }

  async findUserLlmOverride(
    userId: string,
  ): Promise<LlmOverridePayload | null> {
    if (!userId || !this.prisma.userSettings?.findUnique) return null;
    const row = await this.prisma.userSettings
      .findUnique({
        where: { userId },
        select: { editorConfig: true },
      })
      .catch(() => null);
    return resolveDecryptedLlmOverride(row?.editorConfig);
  }

  async findUserProfile(userId: string): Promise<UserProfileContext | null> {
    if (!userId || !this.prisma.user?.findUnique) return null;
    const user = await this.prisma.user
      .findUnique({
        where: { id: userId },
        select: {
          email: true,
          profile: {
            select: {
              name: true,
              institution: true,
            },
          },
          settings: {
            select: {
              preferences: true,
            },
          },
        },
      })
      .catch(() => null);
    if (!user) return null;
    const name = user.profile?.name?.trim() || undefined;
    const email = user.email?.trim() || undefined;
    const institution = user.profile?.institution?.trim() || undefined;

    const isPlainObj = (val: unknown): val is Record<string, unknown> =>
      Boolean(val) && typeof val === 'object' && !Array.isArray(val);
    const rawPrefs: unknown = user.settings?.preferences;
    const onboarding =
      isPlainObj(rawPrefs) && isPlainObj(rawPrefs.onboarding)
        ? rawPrefs.onboarding
        : undefined;

    const rawRole =
      typeof onboarding?.customRole === 'string' && onboarding.customRole.trim()
        ? onboarding.customRole.trim()
        : typeof onboarding?.role === 'string' && onboarding.role.trim()
          ? onboarding.role.trim()
          : undefined;
    const researchFields = Array.isArray(onboarding?.researchFields)
      ? onboarding.researchFields.filter(
          (f): f is string => typeof f === 'string' && f.trim().length > 0,
        )
      : undefined;
    const preferredCitationStyle =
      typeof onboarding?.citationStyle === 'string' &&
      onboarding.citationStyle.trim()
        ? onboarding.citationStyle.trim()
        : undefined;

    if (
      !name &&
      !email &&
      !institution &&
      !rawRole &&
      (!researchFields || researchFields.length === 0) &&
      !preferredCitationStyle
    ) {
      return null;
    }
    return {
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
      ...(institution ? { institution } : {}),
      ...(rawRole ? { academicRole: rawRole } : {}),
      ...(researchFields && researchFields.length > 0
        ? { researchFields }
        : {}),
      ...(preferredCitationStyle ? { preferredCitationStyle } : {}),
    };
  }
}

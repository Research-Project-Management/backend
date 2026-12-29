import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import {
  Prisma,
  Project,
  Role,
  ProjectPriority,
  ProjectState,
} from '@prisma/client';
import {
  ProjectWithMembers,
  AllocatedIdentifier,
  MinimalUser,
  ProjectMemberWithUser,
} from './types/project.type';
import { DEFAULT_WORK_ITEM_STATES } from '@/modules/project/work-item';
import { DEFAULT_PROJECT_MODULES } from './core-modules';
import { DEFAULT_PROJECT_STATES } from '../state/state.constants';
import { deriveProjectPrefix } from './utils/identifier.util';
import { ProjectQueryDto } from './dto/query.dto';
import {
  findAssignedProjectLabels,
  findUserFavoriteProjectIds,
  isProjectFavoritedByUser,
  removeAssignedProjectLabel,
  syncAssignedProjectLabels,
  toggleProjectFavorite,
} from './core-preferences';
import {
  type CreateProjectInput,
  mapMinimalUser,
  mapProjectWithMembers,
  PROJECT_LIST_INCLUDE,
  PROJECT_MUTATION_INCLUDE,
  sanitizeIdentifierPrefix,
  USER_SELECT,
} from './helpers/core-repository.helper';

export {
  type CreateProjectInput,
  mapMinimalUser,
  mapProjectWithMembers,
  type MinimalUser,
  type ProjectMemberWithUser,
  USER_SELECT,
};

@Injectable()
export class CoreRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findProjectsByUser(
    userId: string,
    query?: ProjectQueryDto,
  ): Promise<ProjectWithMembers[]> {
    if (!isUuid(userId)) return [];

    const filter = query?.type || 'all';
    const isArchived = query?.isArchived ?? false;

    const where: Prisma.ProjectWhereInput = {
      deletedAt: null,
      isActive: true,
      isArchived,
      ...(filter === 'created'
        ? { createdById: userId }
        : filter === 'shared'
          ? {
              createdById: { not: userId },
              members: { some: { userId } },
            }
          : {
              OR: [{ createdById: userId }, { members: { some: { userId } } }],
            }),
      ...(query?.stateId ? { stateId: query.stateId } : {}),
      ...(query?.priority ? { priority: query.priority } : {}),
      ...(query?.labelId
        ? { labels: { some: { labelId: query.labelId } } }
        : {}),
      ...(query?.isFavorite === true
        ? { favorites: { some: { userId } } }
        : query?.isFavorite === false
          ? { favorites: { none: { userId } } }
          : {}),
    };

    const projects = await this.prisma.project.findMany({
      where,
      include: {
        state: true,
        ...PROJECT_LIST_INCLUDE,
      },
      orderBy: { updatedAt: 'desc' },
    });
    return projects.map(mapProjectWithMembers);
  }

  async findMembershipsForUser(
    projectIds: string[],
    userId: string,
  ): Promise<Map<string, Role>> {
    if (!projectIds.length || !isUuid(userId)) return new Map();

    const validProjectIds = projectIds.filter(isUuid);
    if (!validProjectIds.length) return new Map();

    const rows = await this.prisma.projectMember.findMany({
      where: {
        userId,
        projectId: { in: validProjectIds },
      },
      select: { projectId: true, role: true },
    });

    return new Map(rows.map((r) => [r.projectId, r.role]));
  }

  async findProjectById(
    projectId: string,
    userId?: string,
  ): Promise<ProjectWithMembers | null> {
    const trimmed = (projectId || '').trim();
    if (!trimmed) return null;

    const where: Prisma.ProjectWhereInput = isUuid(trimmed)
      ? { id: trimmed, deletedAt: null }
      : {
          deletedAt: null,
          ...(userId
            ? {
                OR: [
                  { createdById: userId },
                  { members: { some: { userId } } },
                ],
              }
            : {}),
          AND: [
            {
              OR: [
                { identifier: { equals: trimmed, mode: 'insensitive' } },
                { name: { equals: trimmed, mode: 'insensitive' } },
              ],
            },
          ],
        };

    const project = await this.prisma.project.findFirst({
      where,
      include: {
        createdBy: { select: USER_SELECT },
        lead: { select: USER_SELECT },
        members: {
          include: { user: { select: USER_SELECT } },
          orderBy: { joinedAt: 'asc' },
        },
        labels: { include: { label: true } },
        _count: { select: { members: true } },
        state: true,
        space: { select: { id: true } },
      },
    });
    return project ? mapProjectWithMembers(project) : null;
  }

  async findProjectByIdIncludingDeleted(
    projectId: string,
  ): Promise<ProjectWithMembers | null> {
    const trimmed = (projectId || '').trim();
    if (!trimmed || !isUuid(trimmed)) return null;

    const project = await this.prisma.project.findUnique({
      where: { id: trimmed },
      include: {
        createdBy: { select: USER_SELECT },
        lead: { select: USER_SELECT },
        members: {
          include: { user: { select: USER_SELECT } },
          orderBy: { joinedAt: 'asc' },
        },
        labels: { include: { label: true } },
        _count: { select: { members: true } },
        state: true,
        space: { select: { id: true } },
      },
    });
    return project ? mapProjectWithMembers(project) : null;
  }

  async findProjectByIdentifier(
    identifier: string,
    userId?: string,
  ): Promise<ProjectWithMembers | null> {
    const whereClause: Prisma.ProjectWhereInput = {
      identifier: { equals: identifier.trim(), mode: 'insensitive' },
      deletedAt: null,
      ...(userId ? { createdById: userId } : {}),
    };

    const project = await this.prisma.project.findFirst({
      where: whereClause,
      include: {
        state: true,
        ...PROJECT_MUTATION_INCLUDE,
      },
    });
    return project ? mapProjectWithMembers(project) : null;
  }

  async isIdentifierTaken(
    identifier: string,
    userId?: string,
  ): Promise<boolean> {
    if (!identifier) return false;
    // DB unique constraint uq_projects_creator_identifier includes soft-deleted rows.
    const whereClause: Prisma.ProjectWhereInput = {
      identifier: { equals: identifier.trim(), mode: 'insensitive' },
      ...(userId ? { createdById: userId } : {}),
    };
    const count = await this.prisma.project.count({ where: whereClause });
    return count > 0;
  }

  async findAvailableIdentifier(
    desiredPrefix: string,
    userId?: string,
  ): Promise<string> {
    const clean = sanitizeIdentifierPrefix(desiredPrefix);
    const baseCandidate = clean.slice(0, 10);
    if (!(await this.isIdentifierTaken(baseCandidate, userId))) {
      return baseCandidate;
    }

    let suffix = 2;
    while (true) {
      const suffixStr = String(suffix);
      const baseLen = Math.min(clean.length, 10 - suffixStr.length);
      const candidate = `${clean.slice(0, baseLen)}${suffixStr}`;
      if (!(await this.isIdentifierTaken(candidate, userId))) {
        return candidate;
      }
      suffix++;
    }
  }

  async createProject(
    userId: string,
    data: CreateProjectInput,
  ): Promise<ProjectWithMembers> {
    const rawIdentifier =
      data.identifier?.trim().toUpperCase() ||
      deriveProjectPrefix(data.identifier, data.name);
    const identifier = sanitizeIdentifierPrefix(rawIdentifier).slice(0, 10);

    if (await this.isIdentifierTaken(identifier, userId)) {
      throw new BadRequestException(
        `A project with identifier "${identifier}" already exists in your workspace.`,
      );
    }

    const project = await this.prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          name: data.name.trim(),
          identifier,
          avatar: data.avatar || '',
          coverImage: data.coverImage || '',
          description: data.description || '',
          institution: data.institution?.trim() || null,
          priority: data.priority || ProjectPriority.none,
          startDate: data.startDate || null,
          targetDate: data.targetDate || null,
          modules: data.modules || [...DEFAULT_PROJECT_MODULES],
          settings: (data.settings || {}) as Prisma.InputJsonValue,
          createdById: userId,
          leadUserId: userId,
          members: { create: { userId, role: Role.owner } },
          ...(data.labelIds && data.labelIds.length > 0
            ? {
                labels: {
                  create: data.labelIds.map((labelId) => ({ labelId })),
                },
              }
            : {}),
          projectStates: {
            create: DEFAULT_PROJECT_STATES.map((s) => ({
              name: s.name,
              description: s.description,
              color: s.color,
              group: s.group,
              sequence: s.sequence,
              isDefault: s.isDefault,
            })),
          },
        },
        include: {
          ...PROJECT_MUTATION_INCLUDE,
          projectStates: true,
        },
      });
      await tx.space.upsert({
        where: { id: created.id },
        update: {
          type: 'project',
          projectId: created.id,
        },
        create: {
          id: created.id,
          type: 'project',
          projectId: created.id,
        },
      });
      await tx.workItemState.createMany({
        data: DEFAULT_WORK_ITEM_STATES.map((s) => ({
          spaceId: created.id,
          name: s.name,
          color: s.color,
          group: s.group,
          sequence: s.sequence,
          isDefault: s.isDefault ?? false,
          description: s.description || '',
        })),
        skipDuplicates: true,
      });
      return created;
    });

    const defaultProjectState =
      (data.stateId
        ? project.projectStates?.find(
            (s: ProjectState) => s.id === data.stateId,
          )
        : null) ||
      project.projectStates?.find((s: ProjectState) => s.isDefault) ||
      project.projectStates?.[0];

    if (defaultProjectState) {
      await this.prisma.project.update({
        where: { id: project.id },
        data: { stateId: defaultProjectState.id },
      });
      project.stateId = defaultProjectState.id;
    }

    return mapProjectWithMembers({
      ...project,
      state: defaultProjectState ?? null,
    });
  }

  async updateProject(
    projectId: string,
    data: Prisma.ProjectUpdateInput,
  ): Promise<ProjectWithMembers> {
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data,
      include: PROJECT_MUTATION_INCLUDE,
    });
    return mapProjectWithMembers(project);
  }

  async setProjectLead(
    projectId: string,
    leadUserId: string,
  ): Promise<ProjectWithMembers> {
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data: { lead: { connect: { id: leadUserId } } },
      include: PROJECT_MUTATION_INCLUDE,
    });
    return mapProjectWithMembers(project);
  }

  async softDeleteProject(projectId: string): Promise<Project> {
    return this.prisma.project.update({
      where: { id: projectId },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  async restoreProject(projectId: string): Promise<ProjectWithMembers> {
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data: { deletedAt: null, isActive: true },
      include: PROJECT_MUTATION_INCLUDE,
    });
    return mapProjectWithMembers(project);
  }

  async archiveProject(projectId: string): Promise<ProjectWithMembers> {
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data: { isArchived: true, archivedAt: new Date() },
      include: PROJECT_LIST_INCLUDE,
    });
    return mapProjectWithMembers(project);
  }

  async unarchiveProject(projectId: string): Promise<ProjectWithMembers> {
    const project = await this.prisma.project.update({
      where: { id: projectId },
      data: { isArchived: false, archivedAt: null },
      include: PROJECT_LIST_INCLUDE,
    });
    return mapProjectWithMembers(project);
  }

  async findArchivedProjectsByUser(
    userId: string,
  ): Promise<ProjectWithMembers[]> {
    if (!isUuid(userId)) return [];

    const projects = await this.prisma.project.findMany({
      where: {
        OR: [{ createdById: userId }, { members: { some: { userId } } }],
        isArchived: true,
        deletedAt: null,
      },
      include: PROJECT_LIST_INCLUDE,
      orderBy: { updatedAt: 'desc' },
    });
    return projects.map(mapProjectWithMembers);
  }

  async allocateWorkItemIdentifier(
    projectId: string,
  ): Promise<AllocatedIdentifier> {
    return this.prisma.$transaction(
      async (tx) => {
        const updated = await tx.project.update({
          where: { id: projectId },
          data: { workItemSequence: { increment: 1 } },
          select: { identifier: true, workItemSequence: true },
        });
        return {
          identifier: `${updated.identifier}-${updated.workItemSequence}`,
          sequenceNumber: updated.workItemSequence,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async deleteColumnWithWorkItemMigration(
    spaceId: string,
    stateId: string,
    fallbackStateId: string,
  ): Promise<Project> {
    return this.prisma.$transaction(async (tx) => {
      await tx.workItem.updateMany({
        where: { spaceId, stateId, deletedAt: null },
        data: { stateId: fallbackStateId },
      });
      return tx.project.findUniqueOrThrow({ where: { id: spaceId } });
    });
  }

  async isProjectMember(projectId: string, userId: string): Promise<boolean> {
    if (!isUuid(projectId) || !isUuid(userId)) return false;
    const count = await this.prisma.projectMember.count({
      where: { projectId, userId },
    });
    return count > 0;
  }

  async getProjectSettings(
    projectId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!isUuid(projectId)) return null;
    const proj = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { settings: true },
    });
    return (proj?.settings as Record<string, unknown>) || null;
  }

  async getUserStatusAndOwnedProjectCount(userId: string): Promise<{
    status: string;
    ownedProjectCount: number;
  } | null> {
    if (!isUuid(userId)) return null;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        projectMembers: {
          where: { role: Role.owner, project: { deletedAt: null } },
          select: { projectId: true },
        },
      },
    });
    if (!user) return null;

    return {
      status: user.status,
      ownedProjectCount: user.projectMembers.length,
    };
  }

  async findByIdentifier(identifier: string, userId?: string) {
    return this.prisma.project.findFirst({
      where: {
        identifier: { equals: identifier.trim(), mode: 'insensitive' },
        ...(userId ? { createdById: userId } : {}),
        deletedAt: null,
      },
    });
  }

  async findTrashedProjectsByUser(
    userId: string,
  ): Promise<ProjectWithMembers[]> {
    const raw = await this.prisma.project.findMany({
      where: {
        deletedAt: { not: null },
        OR: [{ createdById: userId }, { members: { some: { userId } } }],
      },
      include: {
        createdBy: { select: USER_SELECT },
        ...PROJECT_MUTATION_INCLUDE,
      },
      orderBy: { deletedAt: 'desc' },
    });
    return raw.map(mapProjectWithMembers);
  }

  async permanentDeleteProject(projectId: string) {
    return this.prisma.project.delete({ where: { id: projectId } });
  }

  async findProjectStateById(projectId: string, stateId: string) {
    if (!isUuid(projectId) || !isUuid(stateId)) return null;
    return this.prisma.projectState?.findFirst?.({
      where: { id: stateId, projectId },
      select: { id: true },
    });
  }

  async findUserFavoriteProjectIds(userId: string): Promise<Set<string>> {
    return findUserFavoriteProjectIds(this.prisma, userId);
  }

  async isProjectFavoritedByUser(
    projectId: string,
    userId: string,
  ): Promise<boolean> {
    return isProjectFavoritedByUser(this.prisma, projectId, userId);
  }

  async toggleProjectFavorite(
    projectId: string,
    userId: string,
    desiredState?: boolean,
  ): Promise<boolean> {
    return toggleProjectFavorite(this.prisma, projectId, userId, desiredState);
  }

  async findAssignedProjectLabels(projectId: string) {
    return findAssignedProjectLabels(this.prisma, projectId);
  }

  async syncAssignedProjectLabels(
    projectId: string,
    userId: string,
    labelIds: string[],
  ) {
    return syncAssignedProjectLabels(this.prisma, projectId, userId, labelIds);
  }

  async removeAssignedProjectLabel(projectId: string, labelId: string) {
    return removeAssignedProjectLabel(this.prisma, projectId, labelId);
  }
}

export { CoreRepository as ProjectRepository };

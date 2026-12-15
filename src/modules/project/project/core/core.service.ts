import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CoreRepository } from './core.repository';
import { Role, EntityType, Prisma } from '@prisma/client';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { RedisCacheService } from '@/core';
import { CACHE_KEYS, CACHE_TTL_SECONDS } from './constants/cache.constant';
import { PROJECT_ACCESS_REDIS_KEYS } from '../access/constants/redis.constant';
import { CreateProjectDto } from './dto/create.dto';
import { UpdateProjectDto } from './dto/update.dto';
import { ProjectQueryDto } from './dto/query.dto';
import {
  ProjectWithMembers,
  EnrichedProject,
  AllocatedIdentifier,
  ProjectPermissions,
} from './types/project.type';
import {
  calculateProjectPermissions,
  sanitizeProjectSettingsForRole,
} from './utils/permission.util';
import { ArchiveService } from '../archive/archive.service';
import { deriveProjectPrefix } from './utils/identifier.util';
import {
  findTrashedProjects,
  permanentlyDeleteProject,
  ProjectLifecycleDependencies,
  restoreProject,
  softDeleteProject,
} from './core-lifecycle';
import {
  assignProjectLabels,
  getProjectLabels,
  removeProjectLabel,
  PreferenceActionDependencies,
  toggleFavorite,
} from './core-preference-actions';
import { checkIdentifierAvailability } from './core-identifiers';
import {
  allocateWorkItemIdentifier,
  assertProjectExists,
  getProjectPrefix,
  getProjectSettings,
  isProjectMember,
} from './core-access';
import { findUserProjects, resolveUserRoleInProject } from './core-query';

export const ALLOWED_PROJECT_MODULES = new Set([
  'overview',
  'work-items',
  'milestones',
  'experiments',
  'pages',
  'analytics',
  'archives',
  'chat',
]);

export function sanitizeModules(modules?: string[]): string[] {
  if (!modules || !Array.isArray(modules) || modules.length === 0) {
    return [
      'overview',
      'work-items',
      'milestones',
      'pages',
      'chat',
      'analytics',
      'archives',
    ];
  }
  const filtered = Array.from(
    new Set(
      modules
        .map((m) => {
          const lower = String(m).trim().toLowerCase();
          if (lower === 'work_items') return 'work-items';
          if (lower === 'messages') return 'chat';
          return lower;
        })
        .filter((m) => ALLOWED_PROJECT_MODULES.has(m)),
    ),
  );
  return filtered.length > 0
    ? filtered
    : [
        'overview',
        'work-items',
        'milestones',
        'pages',
        'chat',
        'analytics',
        'archives',
      ];
}

@Injectable()
export class CoreService {
  constructor(
    private readonly projectRepo: CoreRepository,
    @Optional() private readonly archiveService?: ArchiveService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  private async invalidateProjectCache(
    projectId: string,
    affectedUserIds: string[] = [],
  ): Promise<void> {
    if (!this.cache) return;
    const keys = [
      CACHE_KEYS.detail(projectId),
      CACHE_KEYS.overview(projectId),
      ...affectedUserIds.flatMap((uid) => [
        CACHE_KEYS.userProjects(uid),
        PROJECT_ACCESS_REDIS_KEYS.context(projectId, uid),
        PROJECT_ACCESS_REDIS_KEYS.role(projectId, uid),
      ]),
    ];
    try {
      await Promise.all(keys.map((k) => this.cache!.del(k)));
    } catch (_err) {
      // Best effort cache invalidation
    }
  }

  private lifecycleDependencies(): ProjectLifecycleDependencies {
    return {
      repository: this.projectRepo,
      invalidateCache: (projectId, userIds) =>
        this.invalidateProjectCache(projectId, userIds),
      emit: (event) => this.eventEmitter?.emit('project.deleted', event),
      emitPermanentDelete: (event) =>
        this.eventEmitter?.emit('project.permanently_deleted', event),
    };
  }

  private preferenceDependencies(): PreferenceActionDependencies {
    return {
      repository: this.projectRepo,
      invalidateCache: (projectId, userIds) =>
        this.invalidateProjectCache(projectId, userIds),
    };
  }

  async findUserProjects(
    userId: string,
    query?: ProjectQueryDto,
  ): Promise<{
    projects: EnrichedProject[];
    myProjects: EnrichedProject[];
    sharedProjects: EnrichedProject[];
    total: number;
  }> {
    return findUserProjects(this.projectRepo, userId, query);
  }

  /**
   * Find single project by ID with enriched roles, permissions, and favorites.
   */
  async findById(
    projectId: string,
    userId: string,
  ): Promise<{
    project: EnrichedProject;
    yourRole: Role;
    permissions: ProjectPermissions;
  }> {
    const cacheKey = CACHE_KEYS.detail(projectId);

    const projectFetch = async (): Promise<ProjectWithMembers> => {
      const proj = await this.projectRepo.findProjectById(projectId, userId);
      if (!proj) {
        throw new NotFoundException('Project not found');
      }
      return proj;
    };

    const project = this.cache
      ? await this.cache.wrap(cacheKey, projectFetch, CACHE_TTL_SECONDS.DETAIL)
      : await projectFetch();
    const yourRole = resolveUserRoleInProject(project, userId);
    const permissions = calculateProjectPermissions(
      yourRole,
      project.isActive,
      project.isArchived,
    );
    const isFavorite =
      (await this.projectRepo.isProjectFavoritedByUser?.(project.id, userId)) ??
      false;

    return {
      project: {
        ...project,
        settings: sanitizeProjectSettingsForRole(project.settings, yourRole),
        yourRole,
        permissions,
        isFavorite,
        projectLabelsList: project.labels?.map((l) => l.label) || [],
      },
      yourRole,
      permissions,
    };
  }

  /**
   * Create a new project. The caller becomes project 'owner'.
   */
  async create(
    userId: string,
    dto: CreateProjectDto,
  ): Promise<{ project: ProjectWithMembers }> {
    // Progressive Gating: Unverified users can create at most 1 sandbox project when email verification is enabled
    if (process.env.REQUIRE_EMAIL_VERIFICATION === 'true') {
      const userMeta =
        await this.projectRepo.getUserStatusAndOwnedProjectCount(userId);
      if (
        userMeta &&
        userMeta.status === 'pending_verification' &&
        userMeta.ownedProjectCount >= 1
      ) {
        throw new ForbiddenException({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          message:
            'Please verify your email address to create additional projects. Unverified accounts are limited to 1 sandbox project.',
        });
      }
    }

    const rawIdentifier = dto.identifier?.trim().toUpperCase();
    const desiredIdentifier =
      (rawIdentifier || deriveProjectPrefix(null, dto.name))
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .replace(/[^A-Z0-9_-]/g, '')
        .slice(0, 10) || 'PROJ';

    const isTaken = await this.projectRepo.isIdentifierTaken(
      desiredIdentifier,
      userId,
    );
    if (isTaken) {
      throw new BadRequestException(
        `A project with identifier "${desiredIdentifier}" already exists in your workspace.`,
      );
    }

    const identifier = desiredIdentifier;

    const project = await this.projectRepo.createProject(userId, {
      name: dto.name,
      identifier,
      avatar: dto.avatar || '',
      coverImage: dto.coverImage || dto.cover || '',
      description: dto.description || '',
      institution: dto.institution?.trim() || null,
      stateId: dto.stateId,
      priority: dto.priority,
      startDate: dto.startDate ? new Date(dto.startDate) : null,
      targetDate: dto.targetDate ? new Date(dto.targetDate) : null,
      labelIds: dto.labelIds,
      modules: sanitizeModules(dto.modules),
      ...(dto.isPrivate !== undefined
        ? { settings: { isPrivate: dto.isPrivate } }
        : {}),
    });

    await this.invalidateProjectCache(project.id, [userId]);

    this.eventEmitter?.emit(
      'project.created',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: project.id,
        verb: 'created',
        actorId: userId,
        projectId: project.id,
      }),
    );

    return { project };
  }

  /**
   * Update an existing project.
   */
  async update(
    projectId: string,
    dto: UpdateProjectDto,
    actorId?: string,
  ): Promise<{ project: ProjectWithMembers }> {
    const existing = await this.projectRepo.findProjectById(projectId);
    if (!existing) {
      throw new NotFoundException('Project not found');
    }

    if (dto.identifier !== undefined && dto.identifier) {
      const identifier = dto.identifier.trim().toUpperCase();
      const duplicate = await this.projectRepo.findProjectByIdentifier(
        identifier,
        existing.createdById,
      );
      if (duplicate && duplicate.id !== projectId) {
        throw new BadRequestException(
          `Project with identifier "${identifier}" already exists`,
        );
      }
      dto.identifier = identifier;
    }

    if (dto.stateId !== undefined && dto.stateId !== null) {
      if (typeof this.projectRepo.findProjectStateById === 'function') {
        const validState = await this.projectRepo.findProjectStateById(
          existing.id,
          dto.stateId,
        );
        if (!validState) {
          throw new BadRequestException(
            'Invalid stateId: state does not belong to this project',
          );
        }
      }
    }

    const coverVal = dto.coverImage !== undefined ? dto.coverImage : dto.cover;
    const existingSettings =
      existing.settings &&
      typeof existing.settings === 'object' &&
      !Array.isArray(existing.settings)
        ? (existing.settings as Record<string, unknown>)
        : {};
    const mergedSettings =
      dto.settings !== undefined || dto.isPrivate !== undefined
        ? {
            ...existingSettings,
            ...(dto.settings ?? {}),
            ...(dto.isPrivate !== undefined
              ? { isPrivate: dto.isPrivate }
              : {}),
          }
        : undefined;

    const project = await this.projectRepo.updateProject(projectId, {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.identifier !== undefined && { identifier: dto.identifier }),
      ...(dto.avatar !== undefined && { avatar: dto.avatar }),
      ...(coverVal !== undefined && { coverImage: coverVal }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.institution !== undefined && {
        institution: dto.institution.trim() || null,
      }),
      ...(dto.priority !== undefined && { priority: dto.priority }),
      ...(dto.stateId !== undefined && { stateId: dto.stateId }),
      ...(dto.startDate !== undefined && {
        startDate: dto.startDate ? new Date(dto.startDate) : null,
      }),
      ...(dto.targetDate !== undefined && {
        targetDate: dto.targetDate ? new Date(dto.targetDate) : null,
      }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      ...(dto.isArchived !== undefined && {
        isArchived: dto.isArchived,
        archivedAt: dto.isArchived ? new Date() : null,
      }),
      ...(dto.modules !== undefined && {
        modules: sanitizeModules(dto.modules),
      }),
      ...(mergedSettings !== undefined && {
        settings: mergedSettings,
      }),
    });

    if (
      dto.labelIds !== undefined &&
      actorId &&
      this.projectRepo.syncAssignedProjectLabels
    ) {
      await this.projectRepo.syncAssignedProjectLabels(
        projectId,
        actorId,
        dto.labelIds,
      );
    }

    if (
      dto.isFavorite !== undefined &&
      actorId &&
      this.projectRepo.toggleProjectFavorite
    ) {
      await this.projectRepo.toggleProjectFavorite(
        projectId,
        actorId,
        dto.isFavorite,
      );
    }

    const memberIds = project.members?.map((m) => m.userId) || [];
    await this.invalidateProjectCache(projectId, memberIds);

    this.eventEmitter?.emit(
      'project.updated',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: project.id,
        verb: 'updated',
        actorId: actorId || '',
        projectId: project.id,
      }),
    );

    return { project };
  }

  /**
   * Archive a project (delegates to ArchiveService).
   */
  async archive(
    projectId: string,
    userId?: string,
  ): Promise<{
    message: string;
    project: ProjectWithMembers;
  }> {
    if (!this.archiveService) {
      throw new NotFoundException('ArchiveService is not available');
    }
    return this.archiveService.archive(projectId, userId);
  }

  /**
   * Unarchive/restore an archived project to active status (delegates to ArchiveService).
   */
  async unarchive(
    projectId: string,
    userId?: string,
  ): Promise<{
    message: string;
    project: ProjectWithMembers;
  }> {
    if (!this.archiveService) {
      throw new NotFoundException('ArchiveService is not available');
    }
    return this.archiveService.unarchive(projectId, userId);
  }

  /**
   * Find archived projects accessible by a user (delegates to ArchiveService).
   */
  async findArchived(userId: string): Promise<{ projects: EnrichedProject[] }> {
    if (!this.archiveService) {
      return { projects: [] };
    }
    return this.archiveService.findArchived(userId);
  }

  // --- Facade / Gateway methods for other modules ---

  /**
   * Asserts that a project exists and is active, returning its entity or throwing NotFoundException.
   */
  async assertProjectExists(projectId: string): Promise<ProjectWithMembers> {
    return assertProjectExists(this.projectRepo, projectId);
  }

  /**
   * Checks whether a given user is enrolled as an active member of the project.
   */
  async isProjectMember(projectId: string, userId: string): Promise<boolean> {
    return isProjectMember(this.projectRepo, projectId, userId);
  }

  /**
   * Retrieves configuration/settings JSON for a project.
   */
  async getProjectSettings(
    projectId: string,
  ): Promise<Record<string, unknown> | null> {
    return getProjectSettings(this.projectRepo, projectId);
  }

  /**
   * Allocates the next sequential human-readable WorkItem identifier (e.g. 'BIO-42').
   */
  async allocateWorkItemIdentifier(
    projectId: string,
  ): Promise<AllocatedIdentifier> {
    return allocateWorkItemIdentifier(this.projectRepo, projectId);
  }

  /**
   * Gets the short prefix code for work items in this project (e.g. 'BIO').
   */
  async getProjectPrefix(projectId: string): Promise<string> {
    return getProjectPrefix(this.projectRepo, projectId);
  }

  async permanentDeleteProject(
    projectId: string,
    userId: string,
  ): Promise<{ message: string }> {
    return permanentlyDeleteProject(
      this.lifecycleDependencies(),
      projectId,
      userId,
    );
  }

  async softDeleteProject(
    projectId: string,
    userId: string,
  ): Promise<{ message: string }> {
    return softDeleteProject(this.lifecycleDependencies(), projectId, userId);
  }

  async restoreProject(
    projectId: string,
    userId: string,
  ): Promise<{ message: string; project: EnrichedProject }> {
    return restoreProject(this.lifecycleDependencies(), projectId, userId);
  }

  async findTrashedProjects(userId: string): Promise<EnrichedProject[]> {
    return findTrashedProjects(this.projectRepo, userId);
  }

  /**
   * Check if a project identifier is available for the user and provide suggestion if taken.
   */
  async checkIdentifierAvailability(
    userId: string,
    identifier?: string,
    name?: string,
  ): Promise<{
    available: boolean;
    identifier: string;
    suggested: string;
  }> {
    return checkIdentifierAvailability(
      this.projectRepo,
      userId,
      identifier,
      name,
    );
  }

  async toggleFavorite(
    projectId: string,
    userId: string,
    desiredState?: boolean,
  ): Promise<{ projectId: string; isFavorite: boolean }> {
    return toggleFavorite(
      this.preferenceDependencies(),
      projectId,
      userId,
      desiredState,
    );
  }

  async getProjectLabels(projectId: string) {
    return getProjectLabels(this.projectRepo, projectId);
  }

  async assignProjectLabels(
    projectId: string,
    userId: string,
    labelIds: string[],
  ) {
    return assignProjectLabels(
      this.preferenceDependencies(),
      projectId,
      userId,
      labelIds,
    );
  }

  async removeProjectLabel(projectId: string, userId: string, labelId: string) {
    return removeProjectLabel(
      this.preferenceDependencies(),
      projectId,
      userId,
      labelId,
    );
  }
}

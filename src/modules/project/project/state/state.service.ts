import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ProjectState, EntityType } from '@prisma/client';
import { StateRepository } from './state.repository';
import {
  DEFAULT_PROJECT_STATES,
  DefaultProjectStateTemplate,
} from './state.constants';
import { ProjectCurrentStateResponseDto } from './dto/project-state-response.dto';
import {
  CreateProjectStateDto,
  UpdateProjectStateItemDto,
  ReorderProjectStatesDto,
} from './dto/project-state.dto';
import { RedisCacheService, isUuid } from '@/core';
import { CACHE_KEYS } from '@/modules/project/project/core/constants/cache.constant';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';

function isPrismaUniqueError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002',
  );
}

@Injectable()
export class StateService {
  constructor(
    private readonly stateRepo: StateRepository,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  /**
   * Get default template states to suggest when users want to reset or initialize.
   */
  getDefaultStatesTemplate(): DefaultProjectStateTemplate[] {
    return DEFAULT_PROJECT_STATES;
  }

  /**
   * Retrieve all states configured for a project (ordered by sequence).
   * An active project must retain at least one lifecycle state.
   */
  async getProjectStates(projectId: string): Promise<ProjectState[]> {
    return this.stateRepo.findProjectStates(projectId);
  }

  /**
   * Get the current state details for a project.
   * Legacy projects may still contain a NULL state during migration; new transitions
   * cannot create additional unassigned projects.
   */
  async getProjectCurrentState(
    projectId: string,
  ): Promise<ProjectCurrentStateResponseDto> {
    const project = await this.stateRepo.findProjectState(projectId);
    if (!project) {
      throw new NotFoundException(`Project with ID "${projectId}" not found`);
    }

    if (!project.stateId || !project.state) {
      throw new ConflictException(
        `Project with ID "${project.id}" has no lifecycle state assigned`,
      );
    }

    return {
      projectId: project.id,
      stateId: project.stateId,
      state: project.state,
      stateLabel: project.state.name,
    };
  }

  /**
   * Create a new custom state for a project.
   */
  async createCustomState(
    projectId: string,
    dto: CreateProjectStateDto,
    actorId?: string,
  ): Promise<ProjectState> {
    let created: ProjectState;
    try {
      created = await this.stateRepo.createProjectState(projectId, dto);
    } catch (err) {
      if (isPrismaUniqueError(err)) {
        throw new ConflictException(
          `State "${dto.name.trim()}" already exists in this project`,
        );
      }
      throw err;
    }
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.state.created',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'project_state_created',
        field: 'state',
        newValue: created.name,
        actorId: actorId || '',
        projectId,
      }),
    );

    return created;
  }

  /**
   * Update an existing state (name, color, description, sequence).
   */
  async updateCustomState(
    projectId: string,
    stateId: string,
    dto: UpdateProjectStateItemDto,
    actorId?: string,
  ): Promise<ProjectState> {
    const existing = await this.stateRepo.findProjectStateById(
      projectId,
      stateId,
    );
    if (!existing) {
      throw new NotFoundException(
        `State with ID "${stateId}" not found in project`,
      );
    }

    if (dto.name !== undefined && !dto.name.trim()) {
      throw new BadRequestException('State name cannot be empty');
    }

    let updated: ProjectState;
    try {
      updated = await this.stateRepo.updateProjectStateItem(
        projectId,
        stateId,
        dto,
      );
    } catch (err) {
      if (isPrismaUniqueError(err)) {
        throw new ConflictException(
          `State "${dto.name?.trim()}" already exists in this project`,
        );
      }
      throw err;
    }
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.state.updated',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'project_state_updated',
        field: 'state',
        oldValue: existing.name,
        newValue: updated.name,
        actorId: actorId || '',
        projectId,
      }),
    );

    return updated;
  }

  /**
   * Drag & drop reorder: update sequence positions of project's states.
   */
  /**
   * Reset project states to the 8 standard default states.
   */
  async resetProjectStates(
    projectId: string,
    actorId?: string,
  ): Promise<ProjectState[]> {
    const project = await this.stateRepo.findProjectState(projectId);
    if (!project) {
      throw new NotFoundException(`Project with ID "${projectId}" not found`);
    }

    const resetStates = await this.stateRepo.resetProjectStates(projectId);
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.states.reset',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'project_states_reset',
        field: 'state',
        actorId: actorId || '',
        projectId,
      }),
    );

    return resetStates;
  }

  async reorderStates(
    projectId: string,
    dto: ReorderProjectStatesDto,
    actorId?: string,
  ): Promise<ProjectState[]> {
    const reordered = await this.stateRepo.reorderProjectStates(
      projectId,
      dto.states,
    );
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.states.reordered',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'project_states_reordered',
        field: 'sequence',
        actorId: actorId || '',
        projectId,
      }),
    );

    return reordered;
  }

  /**
   * Delete a state permanently while preserving at least one lifecycle state.
   */
  async deleteCustomState(
    projectId: string,
    stateId: string,
    fallbackStateId?: string,
    actorId?: string,
  ): Promise<{ success: boolean; deletedId: string; message: string }> {
    const state = await this.stateRepo.findProjectStateById(projectId, stateId);
    if (!state) {
      throw new NotFoundException(`State with ID "${stateId}" not found`);
    }

    const remainingStates = await this.stateRepo.findProjectStates(projectId);
    if (remainingStates.length <= 1) {
      throw new BadRequestException(
        'A project must retain at least one lifecycle state',
      );
    }

    if (fallbackStateId) {
      if (!isUuid(fallbackStateId)) {
        throw new BadRequestException('Invalid fallbackStateId');
      }
      if (fallbackStateId === stateId) {
        throw new BadRequestException(
          'Fallback state cannot be the state being deleted',
        );
      }
      const fallbackState = await this.stateRepo.findProjectStateById(
        projectId,
        fallbackStateId,
      );
      if (!fallbackState) {
        throw new BadRequestException(
          `Fallback state "${fallbackStateId}" not found in this project`,
        );
      }
    }

    await this.stateRepo.deleteProjectState(
      projectId,
      stateId,
      fallbackStateId,
    );
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.state.deleted',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'project_state_deleted',
        field: 'state',
        oldValue: state.name,
        actorId: actorId || '',
        projectId,
      }),
    );

    return {
      success: true,
      deletedId: stateId,
      message: `State "${state.name}" deleted successfully`,
    };
  }

  /**
   * Transition project to a target lifecycle state.
   */
  async transitionToState(
    projectId: string,
    targetStateId: string | null,
    actorId?: string,
  ): Promise<ProjectCurrentStateResponseDto> {
    const project = await this.stateRepo.findProjectState(projectId);
    if (!project) {
      throw new NotFoundException(`Project with ID "${projectId}" not found`);
    }

    if (!targetStateId) {
      throw new BadRequestException(
        'Project lifecycle state cannot be unassigned',
      );
    }

    const targetState = await this.stateRepo.findProjectStateById(
      projectId,
      targetStateId,
    );
    if (!targetState) {
      throw new NotFoundException(
        `Target state with ID "${targetStateId}" not found in project`,
      );
    }

    await this.stateRepo.setCurrentProjectState(projectId, targetStateId);
    await this.invalidateProjectCache(projectId);

    this.eventEmitter?.emit(
      'project.updated',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        verb: 'state_changed',
        field: 'state',
        oldValue: project.state?.name ?? '',
        newValue: targetState.name,
        actorId: actorId || '',
        projectId,
      }),
    );

    return {
      projectId: project.id,
      stateId: targetState.id,
      state: targetState,
      stateLabel: targetState.name,
    };
  }

  /**
   * Best-effort cache invalidation after state change.
   */
  private async invalidateProjectCache(projectId: string): Promise<void> {
    if (!this.cache) return;
    try {
      await Promise.all([
        this.cache.del(CACHE_KEYS.detail(projectId)),
        this.cache.del(CACHE_KEYS.overview(projectId)),
      ]);
    } catch (_err) {
      // Best effort
    }
  }
}

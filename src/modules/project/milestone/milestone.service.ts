import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MilestoneDomain } from './domain/milestone.domain';
import { MilestoneDomainError } from './domain/milestone.policy';
import { MilestoneRepository } from './milestone.repository';
import {
  CreateMilestoneDto,
  QueryMilestoneDto,
  UpdateMilestoneDto,
} from './dto/milestone.dto';
import type {
  MilestoneDetail,
  MilestoneWithProgress,
} from './types/milestone.types';
import { RedisCacheService, isUuid } from '@/core';
import { CACHE_KEYS } from '@/modules/project/project/core/constants/cache.constant';

@Injectable()
export class MilestoneService {
  constructor(
    private readonly milestoneRepo: MilestoneRepository,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private emitLifecycleEvent(
    event: string,
    projectId: string,
    entityId?: string,
    userId?: string,
  ): void {
    this.eventEmitter?.emit(event, {
      entityId,
      projectId,
      spaceId: projectId,
      userId,
    });
  }

  private async invalidateOverviewCache(projectId: string): Promise<void> {
    if (!this.cache) return;
    try {
      await Promise.all([
        this.cache.del(CACHE_KEYS.overview(projectId)),
        this.cache.del(CACHE_KEYS.detail(projectId)),
      ]);
    } catch (_err) {
      // Best-effort cache invalidation
    }
  }

  async list(
    projectId: string,
    query?: QueryMilestoneDto,
  ): Promise<{ milestones: MilestoneWithProgress[]; total: number }> {
    const milestones = await this.milestoneRepo.findAllByProject(
      projectId,
      query?.status,
    );
    return { milestones, total: milestones.length };
  }

  async findById(
    projectId: string,
    milestoneId: string,
  ): Promise<MilestoneDetail> {
    const milestone = await this.milestoneRepo.findById(projectId, milestoneId);
    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }
    return milestone;
  }

  async create(
    projectId: string,
    userId: string,
    dto: CreateMilestoneDto,
  ): Promise<MilestoneWithProgress> {
    if (!isUuid(projectId)) {
      throw new BadRequestException(
        'Milestones can only be created inside a valid space',
      );
    }

    const isPersonalSpace =
      projectId.trim().toLowerCase() === userId.trim().toLowerCase();

    if (isPersonalSpace) {
      if (typeof this.milestoneRepo.ensurePersonalSpace === 'function') {
        await this.milestoneRepo.ensurePersonalSpace(userId);
      }
    } else if (typeof this.milestoneRepo.findProject === 'function') {
      const project = await this.milestoneRepo.findProject(projectId);
      if (!project) {
        throw new BadRequestException(
          'Milestones can only be created inside an active project space',
        );
      }
    }

    const sequence =
      dto.sequence ?? (await this.milestoneRepo.nextSequence(projectId));

    let entity: MilestoneDomain<NonNullable<CreateMilestoneDto['status']>>;
    try {
      entity = MilestoneDomain.create({
        spaceId: projectId,
        name: dto.name,
        description: dto.description,
        targetDate: dto.targetDate,
        status: dto.status,
        sequence,
        createdById: userId,
      });
    } catch (err) {
      if (err instanceof MilestoneDomainError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    const created = await this.milestoneRepo.create(entity.toCreateData());
    await this.invalidateOverviewCache(projectId);
    this.emitLifecycleEvent('milestone.created', projectId, created.id, userId);
    return created;
  }

  async update(
    projectId: string,
    milestoneId: string,
    dto: UpdateMilestoneDto,
  ): Promise<MilestoneWithProgress> {
    const existing = await this.findById(projectId, milestoneId);

    let updateData: ReturnType<
      typeof MilestoneDomain.buildUpdate<typeof existing.status>
    >;
    try {
      updateData = MilestoneDomain.buildUpdate({
        currentStatus: existing.status,
        name: dto.name,
        description: dto.description,
        targetDate: dto.targetDate,
        status: dto.status,
        sequence: dto.sequence,
      });
    } catch (err) {
      if (err instanceof MilestoneDomainError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    const updated = await this.milestoneRepo.update(milestoneId, updateData);
    await this.invalidateOverviewCache(projectId);
    this.emitLifecycleEvent('milestone.updated', projectId, milestoneId);
    return updated;
  }

  async remove(
    projectId: string,
    milestoneId: string,
  ): Promise<{ deleted: true; id: string }> {
    await this.findById(projectId, milestoneId);
    await this.milestoneRepo.delete(milestoneId);
    await this.invalidateOverviewCache(projectId);
    this.emitLifecycleEvent('milestone.deleted', projectId, milestoneId);
    return { deleted: true, id: milestoneId };
  }

  async linkWorkItems(
    projectId: string,
    milestoneId: string,
    workItemIds: string[],
  ): Promise<MilestoneDetail> {
    await this.findById(projectId, milestoneId);
    const uniqueIds = Array.from(new Set(workItemIds.filter(Boolean)));
    if (
      uniqueIds.length > 0 &&
      typeof this.milestoneRepo.countValidWorkItems === 'function'
    ) {
      const validCount = await this.milestoneRepo.countValidWorkItems(
        projectId,
        uniqueIds,
      );
      if (validCount !== uniqueIds.length) {
        throw new BadRequestException(
          'One or more work items do not belong to this project',
        );
      }
    }
    await this.milestoneRepo.linkWorkItems(projectId, milestoneId, uniqueIds);
    await this.invalidateOverviewCache(projectId);
    this.emitLifecycleEvent('milestone.updated', projectId, milestoneId);
    return this.findById(projectId, milestoneId);
  }

  async unlinkWorkItem(
    projectId: string,
    milestoneId: string,
    workItemId: string,
  ): Promise<MilestoneDetail> {
    await this.findById(projectId, milestoneId);
    await this.milestoneRepo.unlinkWorkItem(projectId, milestoneId, workItemId);
    await this.invalidateOverviewCache(projectId);
    this.emitLifecycleEvent('milestone.updated', projectId, milestoneId);
    return this.findById(projectId, milestoneId);
  }
}

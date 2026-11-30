import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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

@Injectable()
export class MilestoneService {
  constructor(private readonly milestoneRepo: MilestoneRepository) {}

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
    const sequence =
      dto.sequence ?? (await this.milestoneRepo.nextSequence(projectId));

    let entity: MilestoneDomain<NonNullable<CreateMilestoneDto['status']>>;
    try {
      entity = MilestoneDomain.create({
        projectId,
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

    return this.milestoneRepo.create(entity.toCreateData());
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

    return this.milestoneRepo.update(milestoneId, updateData);
  }

  async remove(
    projectId: string,
    milestoneId: string,
  ): Promise<{ deleted: true; id: string }> {
    await this.findById(projectId, milestoneId);
    await this.milestoneRepo.delete(milestoneId);
    return { deleted: true, id: milestoneId };
  }

  async linkWorkItems(
    projectId: string,
    milestoneId: string,
    workItemIds: string[],
  ): Promise<MilestoneDetail> {
    await this.findById(projectId, milestoneId);
    await this.milestoneRepo.linkWorkItems(projectId, milestoneId, workItemIds);
    return this.findById(projectId, milestoneId);
  }

  async unlinkWorkItem(
    projectId: string,
    milestoneId: string,
    workItemId: string,
  ): Promise<MilestoneDetail> {
    await this.findById(projectId, milestoneId);
    await this.milestoneRepo.unlinkWorkItem(projectId, milestoneId, workItemId);
    return this.findById(projectId, milestoneId);
  }
}

import {
  Injectable,
  Optional,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { LabelRepository } from './label.repository';
import {
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ReorderLabelsDto,
  CreateLabelDto,
  UpdateLabelDto,
  Label,
  LabelWithChildren,
} from './dto/label.dto';
import { RedisCacheService } from '@/core';
import {
  WORK_ITEM_REDIS_KEYS,
  invalidateWorkItemCache,
} from '@/modules/project/work-item/common/constants/redis.constant';

export const DEFAULT_LABEL_PALETTE = [
  '#ef4444', // Red
  '#f97316', // Orange
  '#f59e0b', // Amber
  '#10b981', // Emerald
  '#06b6d4', // Cyan
  '#3b82f6', // Blue
  '#6366f1', // Indigo
  '#8b5cf6', // Violet
  '#ec4899', // Pink
  '#64748b', // Slate
];

@Injectable()
export class LabelService {
  constructor(
    private readonly labelRepository: LabelRepository,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  private async invalidateLabelCache(userId?: string, projectId?: string) {
    if (!this.cache) return;
    const promises: Promise<unknown>[] = [];
    if (userId) {
      promises.push(this.cache.del(WORK_ITEM_REDIS_KEYS.labels(userId)));
    }
    if (projectId) {
      promises.push(
        this.cache.del(WORK_ITEM_REDIS_KEYS.projectLabels(projectId)),
        invalidateWorkItemCache(this.cache, { projectId }),
      );
      if (typeof this.cache.delPattern === 'function') {
        promises.push(
          this.cache.delPattern(
            `${WORK_ITEM_REDIS_KEYS.projectLabels(projectId)}:*`,
          ),
        );
      }
    }
    await Promise.all(promises);
  }

  private pickDefaultColor(): string {
    const paletteIndex = Math.floor(
      Math.random() * DEFAULT_LABEL_PALETTE.length,
    );
    return DEFAULT_LABEL_PALETTE[paletteIndex];
  }

  private async requireProjectLabel(
    projectId: string,
    labelId: string,
  ): Promise<LabelWithChildren> {
    const label = await this.labelRepository.findById(labelId);
    if (!label) {
      throw new NotFoundException('Label not found');
    }
    const labelProjectId = label.projectId ?? label.spaceId;
    if (labelProjectId && labelProjectId !== projectId) {
      throw new ForbiddenException('Label does not belong to this project');
    }
    return label;
  }

  private async validateParentLabel(
    projectId: string,
    parentId: string,
    excludeLabelId?: string,
  ): Promise<void> {
    if (excludeLabelId && parentId === excludeLabelId) {
      throw new BadRequestException('A label cannot be its own parent');
    }
    const parent = await this.labelRepository.findById(parentId);
    if (!parent) {
      throw new NotFoundException('Parent label not found');
    }
    const parentProjectId = parent.projectId ?? parent.spaceId;
    if (parentProjectId !== projectId) {
      throw new BadRequestException(
        'Parent label must belong to the same project',
      );
    }
    if (parent.parentId) {
      throw new BadRequestException(
        excludeLabelId
          ? 'Nesting is limited to 1 level deep. Target parent cannot be a sub-label.'
          : 'Nesting is limited to 1 level deep. Parent label cannot be a sub-label.',
      );
    }
  }

  // ── 1. Project-Scoped Methods ───────────────────────────────────────────────

  async getProjectLabels(projectId: string, type?: string) {
    const cacheKey = type
      ? `${WORK_ITEM_REDIS_KEYS.projectLabels(projectId)}:${type}`
      : WORK_ITEM_REDIS_KEYS.projectLabels(projectId);
    if (this.cache) {
      const cached = await this.cache.get<{ labels: LabelWithChildren[] }>(
        cacheKey,
      );
      if (cached) return cached;
    }

    const project = await this.labelRepository.findProject(projectId);
    if (!project) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }

    const labels = await this.labelRepository.findProjectLabels(
      projectId,
      type,
    );
    const result = { labels };

    if (this.cache) {
      await this.cache.set(cacheKey, result, 1800);
    }
    return result;
  }

  async getProjectLabelById(projectId: string, labelId: string) {
    const label = await this.requireProjectLabel(projectId, labelId);
    return { label };
  }

  async createProjectLabel(
    projectId: string,
    userId: string,
    dto: CreateProjectLabelDto,
  ) {
    const project = await this.labelRepository.findProject(projectId);
    if (!project) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }

    const labelType = (dto.type || 'work_item').trim().toLowerCase();

    const existing = await this.labelRepository.findByNameInProject(
      projectId,
      dto.name,
      labelType,
    );
    if (existing) {
      throw new ConflictException(
        `A label with name "${dto.name}" already exists in this project under ${labelType}`,
      );
    }

    if (dto.parentId) {
      await this.validateParentLabel(projectId, dto.parentId);
    }

    let sortOrder = dto.sortOrder;
    if (sortOrder === undefined) {
      const lastSortOrder = await this.labelRepository.getLastSortOrder(
        projectId,
        dto.parentId,
        labelType,
      );
      sortOrder = lastSortOrder !== null ? lastSortOrder + 10000 : 10000;
    }

    const color = dto.color?.trim() || this.pickDefaultColor();

    const label = await this.labelRepository.create({
      name: dto.name.trim(),
      color,
      description: dto.description?.trim() || null,
      type: labelType,
      sortOrder,
      parentId: dto.parentId || null,
      spaceId: projectId,
      projectId,
      createdById: userId,
    });

    await this.invalidateLabelCache(userId, projectId);
    return { label };
  }

  async updateProjectLabel(
    projectId: string,
    labelId: string,
    dto: UpdateProjectLabelDto,
  ) {
    const existing = await this.requireProjectLabel(projectId, labelId);
    const targetType = (dto.type || existing.type || 'work_item').trim().toLowerCase();

    if (
      dto.name &&
      dto.name.trim().toLowerCase() !== existing.name.toLowerCase()
    ) {
      const duplicate = await this.labelRepository.findByNameInProject(
        projectId,
        dto.name,
        targetType,
        labelId,
      );
      if (duplicate) {
        throw new ConflictException(
          `A label with name "${dto.name}" already exists in this project under ${targetType}`,
        );
      }
    }

    if (dto.parentId !== undefined) {
      if (dto.parentId === labelId) {
        throw new BadRequestException('A label cannot be its own parent');
      }
      if (dto.parentId) {
        if (existing.children && existing.children.length > 0) {
           throw new BadRequestException(
             'Cannot nest a label that already contains sub-labels. Nesting is limited to 1 level deep.',
           );
        }
        await this.validateParentLabel(projectId, dto.parentId, labelId);
      }
    }

    const updated = await this.labelRepository.update(labelId, {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.color !== undefined && { color: dto.color.trim() }),
      ...(dto.description !== undefined && {
        description: dto.description?.trim() || null,
      }),
      ...(dto.type !== undefined && {
        type: dto.type.trim().toLowerCase(),
      }),
      ...(dto.parentId !== undefined && { parentId: dto.parentId }),
      ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
    });

    await this.invalidateLabelCache(existing.createdById, projectId);
    return { label: updated };
  }

  async deleteProjectLabel(projectId: string, labelId: string) {
    const label = await this.requireProjectLabel(projectId, labelId);

    const labelIdsToDetach = [labelId];
    const labelNamesToDetach = [label.name];
    if (label.children && label.children.length > 0) {
      for (const child of label.children) {
        labelIdsToDetach.push(child.id);
        if (child.name) labelNamesToDetach.push(child.name);
      }
    }
    await this.labelRepository.detachMultipleFromWorkItems(
      projectId,
      labelIdsToDetach,
      labelNamesToDetach,
    );

    await this.labelRepository.delete(labelId);

    await this.invalidateLabelCache(label.createdById, projectId);
    return { message: 'Label deleted successfully', labelId };
  }

  async reorderProjectLabels(projectId: string, dto: ReorderLabelsDto) {
    if (!dto.labels?.length) {
      return { message: 'No labels to reorder' };
    }

    await this.labelRepository.reorder(projectId, dto.labels);
    await this.invalidateLabelCache(undefined, projectId);
    return { message: 'Labels reordered successfully' };
  }

  // ── 2. User-Scoped Personal Labels ──────────────────────────────────────────

  async getLabels(userId: string, type?: string, projectId?: string | null) {
    const cacheKey = WORK_ITEM_REDIS_KEYS.labels(userId);

    if (this.cache && !type && projectId === undefined) {
      const cached = await this.cache.get<{ labels: Label[] }>(cacheKey);
      if (cached) return cached;
    }

    const labels = await this.labelRepository.findUserLabels(
      userId,
      type,
      projectId,
    );
    const result = { labels };

    if (this.cache && !type && projectId === undefined) {
      await this.cache.set(cacheKey, result, 3600);
    }

    return result;
  }

  async createLabel(userId: string, dto: CreateLabelDto) {
    const rawProjectId = dto.projectId?.trim();
    const isPersonalProjectId =
      !rawProjectId ||
      ['personal', 'me', 'user', 'null', 'undefined', 'default', ''].includes(
        rawProjectId.toLowerCase(),
      ) ||
      rawProjectId.toLowerCase() === userId.trim().toLowerCase();

    if (rawProjectId && !isPersonalProjectId) {
      return this.createProjectLabel(rawProjectId, userId, dto);
    }

    const labelType = (dto.type || 'work_item').trim().toLowerCase();
    const existing = await this.labelRepository.findDuplicate?.({
      createdById: userId,
      projectId: null,
      name: dto.name,
      type: labelType,
      parentId: dto.parentId,
    });
    if (existing) {
      throw new ConflictException(
        `A label with name "${dto.name}" already exists`,
      );
    }

    const color = dto.color || this.pickDefaultColor();
    const label = await this.labelRepository.create({
      name: dto.name.trim(),
      color,
      description: dto.description || null,
      type: labelType,
      parentId: dto.parentId || null,
      spaceId: userId,
      projectId: null,
      createdById: userId,
    });

    await this.invalidateLabelCache(userId);
    return { label };
  }

  async updateLabel(labelId: string, dto: UpdateLabelDto, userId: string) {
    const existing = await this.labelRepository.findById(labelId);
    if (!existing) {
      throw new NotFoundException('Label not found');
    }
    if (existing.projectId) {
      if (existing.createdById !== userId) {
        throw new ForbiddenException(
          'Use project-scoped label endpoint to update project labels',
        );
      }
      return this.updateProjectLabel(existing.projectId, labelId, dto);
    }
    if (existing.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have permission to update this label',
      );
    }

    const targetType = (dto.type || existing.type || 'work_item').trim().toLowerCase();

    if (
      dto.name &&
      dto.name.trim().toLowerCase() !== existing.name.toLowerCase()
    ) {
      const duplicate = await this.labelRepository.findDuplicate?.({
        createdById: userId,
        projectId: null,
        name: dto.name,
        type: targetType,
        excludeId: labelId,
      });
      if (duplicate) {
        throw new ConflictException(
          `A label with name "${dto.name}" already exists`,
        );
      }
    }

    const label = await this.labelRepository.update(labelId, {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.color !== undefined && { color: dto.color }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.type !== undefined && { type: targetType }),
      ...(dto.parentId !== undefined && { parentId: dto.parentId }),
      ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
    });

    await this.invalidateLabelCache(userId, label.projectId || undefined);
    return { label };
  }

  async deleteLabel(labelId: string, userId: string) {
    const label = await this.labelRepository.findById(labelId);
    if (!label) {
      throw new NotFoundException('Label not found');
    }
    if (label.projectId) {
      if (label.createdById !== userId) {
        throw new ForbiddenException(
          'Use project-scoped label endpoint to delete project labels',
        );
      }
      return this.deleteProjectLabel(label.projectId, labelId);
    }
    if (label.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have permission to delete this label',
      );
    }

    await this.labelRepository.delete(labelId);
    await this.invalidateLabelCache(userId, label.projectId || undefined);
    return { message: 'Label deleted successfully' };
  }
}

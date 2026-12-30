import {
  Injectable,
  Optional,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import {
  LabelRepository,
  normalizeLabelSubsystemType,
} from './label.repository';
import {
  CreateProjectLabelDto,
  UpdateProjectLabelDto,
  ReorderLabelsDto,
  CreateLabelDto,
  UpdateLabelDto,
  ImportLabelsDto,
  Label,
  LabelWithChildren,
} from './dto/label.dto';
import { RedisCacheService } from '@/core';
import { AuthzService } from '@/modules/identity/authz';
import { WORK_ITEM_REDIS_KEYS } from '@/modules/project/work-item/common/constants/redis.constant';
import {
  DEFAULT_LABEL_PALETTE,
  assertMemberHasAllowedRole,
  assertValidParentLabelRecord,
  hasLibraryLabelInHierarchy,
  importLabelRowsBatch,
  invalidateLabelCacheEntries,
  isPersonalLabelSpaceId,
  normalizeRequestedLabelType,
  pickDefaultLabelColor,
  requireProjectLabel,
} from './utils/label.helper';
export { DEFAULT_LABEL_PALETTE };
@Injectable()
export class LabelService {
  constructor(
    private readonly labelRepository: LabelRepository,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly accessService?: AuthzService,
  ) {}
  private async assertProjectRole(
    projectId: string,
    userId: string | undefined,
    allowedRoles: readonly string[],
  ): Promise<void> {
    if (!this.accessService || !userId) return;
    const context = await this.accessService.getMemberAccessContext(
      projectId,
      userId,
    );
    assertMemberHasAllowedRole(context?.role, allowedRoles);
  }
  private async validatePersonalParentLabel(
    userId: string,
    parentId: string,
    excludeLabelId?: string,
  ): Promise<void> {
    if (excludeLabelId && parentId === excludeLabelId) {
      throw new BadRequestException('A label cannot be its own parent');
    }
    const parent = await this.labelRepository.findById(parentId);
    assertValidParentLabelRecord(parent, {
      scope: 'personal',
      userId,
      excludeLabelId,
    });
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
    assertValidParentLabelRecord(parent, {
      scope: 'project',
      spaceId: projectId,
      excludeLabelId,
    });
  }
  async getProjectLabels(projectId: string, type?: string, userId?: string) {
    if (userId) {
      await this.assertProjectRole(projectId, userId, [
        'owner',
        'coordinator',
        'contributor',
        'reviewer',
      ]);
    }

    const normalizedType = normalizeRequestedLabelType(
      type,
      normalizeLabelSubsystemType,
    );
    const cacheKey = normalizedType
      ? `${WORK_ITEM_REDIS_KEYS.projectLabels(projectId)}:${normalizedType}`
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
      normalizedType,
    );
    const result = { labels };

    if (this.cache) {
      await this.cache.set(cacheKey, result, 1800);
    }
    return result;
  }
  async getProjectLabelById(projectId: string, labelId: string) {
    const label = await requireProjectLabel(
      this.labelRepository,
      projectId,
      labelId,
    );
    return { label };
  }
  async getPersonalLabelById(labelId: string, userId: string) {
    const label = await this.labelRepository.findById(labelId);
    if (!label) {
      throw new NotFoundException('Label not found');
    }
    if (label.spaceId && label.spaceId !== label.createdById) {
      throw new ForbiddenException('Label does not belong to personal space');
    }
    if (label.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have permission to view this label',
      );
    }
    return { label };
  }
  async createProjectLabel(
    projectId: string,
    userId: string,
    dto: CreateProjectLabelDto,
  ) {
    await this.assertProjectRole(projectId, userId, [
      'owner',
      'coordinator',
      'contributor',
    ]);

    const project = await this.labelRepository.findProject(projectId);
    if (!project) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }

    const labelType = normalizeLabelSubsystemType(dto.type) || 'work_item';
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

    const color = dto.color?.trim() || pickDefaultLabelColor();
    const label = await this.labelRepository.create({
      name: dto.name.trim(),
      color,
      description: dto.description?.trim() || null,
      type: labelType,
      sortOrder,
      parentId: dto.parentId || null,
      spaceId: projectId,
      createdById: userId,
    });

    await invalidateLabelCacheEntries(this.cache, userId, projectId, {
      isLibraryType: labelType === 'library',
    });
    return { label };
  }
  async updateProjectLabel(
    projectId: string,
    labelId: string,
    dto: UpdateProjectLabelDto,
    userId?: string,
  ) {
    if (userId) {
      await this.assertProjectRole(projectId, userId, [
        'owner',
        'coordinator',
        'contributor',
      ]);
    }

    const existing = await requireProjectLabel(
      this.labelRepository,
      projectId,
      labelId,
    );
    const existingType =
      normalizeLabelSubsystemType(existing.type) || 'work_item';
    const targetType =
      normalizeLabelSubsystemType(dto.type || existing.type) || 'work_item';

    const nameChanged =
      Boolean(dto.name) &&
      dto.name!.trim().toLowerCase() !== existing.name.toLowerCase();
    const typeChanged = Boolean(dto.type) && targetType !== existingType;

    if (nameChanged || typeChanged) {
      const lookupName = dto.name?.trim() || existing.name;
      const duplicate = await this.labelRepository.findByNameInProject(
        projectId,
        lookupName,
        targetType,
        labelId,
      );
      if (duplicate) {
        throw new ConflictException(
          `A label with name "${lookupName}" already exists in this project under ${targetType}`,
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
      ...(dto.type !== undefined && { type: targetType }),
      ...(dto.parentId !== undefined && { parentId: dto.parentId }),
      ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
    });

    await invalidateLabelCacheEntries(
      this.cache,
      existing.createdById,
      projectId,
      {
        isLibraryType: existingType === 'library' || targetType === 'library',
      },
    );
    return { label: updated };
  }
  async deleteProjectLabel(
    projectId: string,
    labelId: string,
    userId?: string,
  ) {
    if (userId) {
      await this.assertProjectRole(projectId, userId, ['owner']);
    }
    const label = await requireProjectLabel(
      this.labelRepository,
      projectId,
      labelId,
    );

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

    const hasLibraryLabel = hasLibraryLabelInHierarchy(
      label.type,
      label.children,
      normalizeLabelSubsystemType,
    );
    await invalidateLabelCacheEntries(
      this.cache,
      label.createdById,
      projectId,
      {
        isLibraryType: hasLibraryLabel,
      },
    );
    return { message: 'Label deleted successfully', labelId };
  }
  async reorderProjectLabels(projectId: string, dto: ReorderLabelsDto) {
    if (!dto.labels?.length) {
      return { message: 'No labels to reorder' };
    }

    await this.labelRepository.reorder(projectId, dto.labels);
    await invalidateLabelCacheEntries(this.cache, undefined, projectId);
    return { message: 'Labels reordered successfully' };
  }
  async importProjectLabels(
    projectId: string,
    userId: string,
    dto: ImportLabelsDto,
  ) {
    await this.assertProjectRole(projectId, userId, [
      'owner',
      'coordinator',
      'contributor',
    ]);

    const project = await this.labelRepository.findProject(projectId);
    if (!project) {
      throw new NotFoundException(`Project not found: ${projectId}`);
    }

    const rows = dto.labels || [];
    const initialSortOrder =
      ((await this.labelRepository.getLastSortOrder(projectId)) ?? 0) + 10000;
    const { createdLabels, skipped, failed } = await importLabelRowsBatch(
      rows,
      {
        projectId,
        userId,
        initialSortOrder,
        normalizeType: normalizeLabelSubsystemType,
        findByNameInProject: (pid, name, type) =>
          this.labelRepository.findByNameInProject(pid, name, type),
        createLabel: (data) => this.labelRepository.create(data),
      },
    );

    await invalidateLabelCacheEntries(this.cache, userId, projectId, {
      isLibraryType: createdLabels.some(
        (l) => normalizeLabelSubsystemType(l.type) === 'library',
      ),
    });
    return {
      created: createdLabels.length,
      skipped,
      failed,
      labels: createdLabels,
    };
  }
  async getLabels(userId: string, type?: string, spaceId?: string | null) {
    const normalizedType = normalizeRequestedLabelType(
      type,
      normalizeLabelSubsystemType,
    );
    const effectiveSpaceId = spaceId ?? userId;
    const cacheKey =
      spaceId && spaceId !== userId
        ? `${WORK_ITEM_REDIS_KEYS.labels(userId)}:${spaceId}`
        : WORK_ITEM_REDIS_KEYS.labels(userId);

    if (this.cache && !normalizedType) {
      const cached = await this.cache.get<{ labels: Label[] }>(cacheKey);
      if (cached) return cached;
    }

    const labels = await this.labelRepository.findUserLabels(
      userId,
      normalizedType,
      effectiveSpaceId,
    );
    const result = { labels };

    if (this.cache && !normalizedType) {
      await this.cache.set(cacheKey, result, 3600);
    }

    return result;
  }

  async createLabel(userId: string, dto: CreateLabelDto) {
    const rawSpaceId = dto.spaceId?.trim();
    if (rawSpaceId && !isPersonalLabelSpaceId(rawSpaceId, userId)) {
      return this.createProjectLabel(rawSpaceId, userId, dto);
    }

    if (dto.parentId) {
      await this.validatePersonalParentLabel(userId, dto.parentId);
    }

    const labelType = normalizeLabelSubsystemType(dto.type) || 'work_item';
    const existing = await this.labelRepository.findDuplicate?.({
      createdById: userId,
      spaceId: null,
      name: dto.name,
      type: labelType,
      parentId: dto.parentId,
    });
    if (existing) {
      throw new ConflictException(
        `A label with name "${dto.name}" already exists`,
      );
    }

    const color = dto.color || pickDefaultLabelColor();
    const label = await this.labelRepository.create({
      name: dto.name.trim(),
      color,
      description: dto.description || null,
      type: labelType,
      parentId: dto.parentId || null,
      spaceId: userId,
      createdById: userId,
    });

    await invalidateLabelCacheEntries(this.cache, userId, undefined, {
      isLibraryType: labelType === 'library',
    });
    return { label };
  }

  async importPersonalLabels(userId: string, dto: ImportLabelsDto) {
    const rows = dto.labels || [];
    const initialSortOrder =
      ((await this.labelRepository.getLastSortOrder(userId)) ?? 0) + 10000;
    const { createdLabels, skipped, failed } = await importLabelRowsBatch(
      rows,
      {
        projectId: userId,
        userId,
        initialSortOrder,
        normalizeType: normalizeLabelSubsystemType,
        findByNameInProject: (spaceId, name, type) =>
          this.labelRepository.findByNameInProject(spaceId, name, type),
        createLabel: (data) => this.labelRepository.create(data),
      },
    );
    await invalidateLabelCacheEntries(this.cache, userId, undefined, {
      isLibraryType: createdLabels.some(
        (label) => normalizeLabelSubsystemType(label.type) === 'library',
      ),
    });
    return {
      created: createdLabels.length,
      skipped,
      failed,
      labels: createdLabels,
    };
  }
  async updateLabel(labelId: string, dto: UpdateLabelDto, userId: string) {
    const existing = await this.labelRepository.findById(labelId);
    if (!existing) {
      throw new NotFoundException('Label not found');
    }
    if (existing.spaceId && existing.spaceId !== existing.createdById) {
      if (!this.accessService && existing.createdById !== userId) {
        throw new ForbiddenException(
          'Use project-scoped label endpoint to update project labels',
        );
      }
      return this.updateProjectLabel(existing.spaceId, labelId, dto, userId);
    }
    if (existing.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have permission to update this label',
      );
    }

    const existingType =
      normalizeLabelSubsystemType(existing.type) || 'work_item';
    const targetType =
      normalizeLabelSubsystemType(dto.type || existing.type) || 'work_item';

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
        await this.validatePersonalParentLabel(userId, dto.parentId, labelId);
      }
    }

    const nameChanged =
      Boolean(dto.name) &&
      dto.name!.trim().toLowerCase() !== existing.name.toLowerCase();
    const typeChanged = Boolean(dto.type) && targetType !== existingType;

    if (nameChanged || typeChanged) {
      const lookupName = dto.name?.trim() || existing.name;
      const duplicate = await this.labelRepository.findDuplicate?.({
        createdById: userId,
        spaceId: null,
        name: lookupName,
        type: targetType,
        excludeId: labelId,
      });
      if (duplicate) {
        throw new ConflictException(
          `A label with name "${lookupName}" already exists`,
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

    const updatedSpaceId =
      label.spaceId && label.spaceId !== label.createdById
        ? label.spaceId
        : undefined;
    await invalidateLabelCacheEntries(this.cache, userId, updatedSpaceId, {
      isLibraryType: existingType === 'library' || targetType === 'library',
    });
    return { label };
  }

  async deleteLabel(labelId: string, userId: string) {
    const label = await this.labelRepository.findById(labelId);
    if (!label) {
      throw new NotFoundException('Label not found');
    }
    if (label.spaceId && label.spaceId !== label.createdById) {
      if (!this.accessService && label.createdById !== userId) {
        throw new ForbiddenException(
          'Use project-scoped label endpoint to delete project labels',
        );
      }
      return this.deleteProjectLabel(label.spaceId, labelId, userId);
    }
    if (label.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have permission to delete this label',
      );
    }

    await this.labelRepository.delete(labelId);
    const hasLibraryLabel = hasLibraryLabelInHierarchy(
      label.type,
      label.children,
      normalizeLabelSubsystemType,
    );
    const deletedSpaceId =
      label.spaceId && label.spaceId !== label.createdById
        ? label.spaceId
        : undefined;
    await invalidateLabelCacheEntries(this.cache, userId, deletedSpaceId, {
      isLibraryType: hasLibraryLabel,
    });
    return { message: 'Label deleted successfully' };
  }
}

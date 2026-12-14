import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import { Prisma, SpaceLabel } from '@prisma/client';
import { Label, LabelWithChildren, ReorderLabelItem } from './dto/label.dto';

function mapLabel(raw: SpaceLabel): Label {
  const isPersonal = raw.spaceId === raw.createdById;
  return {
    ...raw,
    projectId: isPersonal ? null : raw.spaceId,
  };
}

function mapLabelWithChildren(
  raw: SpaceLabel & {
    children?: SpaceLabel[];
    parent?: SpaceLabel | null;
  },
): LabelWithChildren {
  return {
    ...mapLabel(raw),
    ...(raw.children ? { children: raw.children.map(mapLabel) } : {}),
    ...(raw.parent !== undefined
      ? { parent: raw.parent ? mapLabel(raw.parent) : null }
      : {}),
  };
}

export function normalizeLabelSubsystemType(type?: string): string | undefined {
  if (!type) return undefined;
  const t = type.trim().toLowerCase();
  if (
    t === 'work-item' ||
    t === 'work_item' ||
    t === 'workitems' ||
    t === 'work-items'
  )
    return 'work_item';
  if (t === 'page' || t === 'pages') return 'page';
  if (t === 'library' || t === 'libraries' || t === 'tag' || t === 'tags')
    return 'library';
  return t;
}

@Injectable()
export class LabelRepository {
  private readonly logger = new Logger(LabelRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async findProjectLabels(
    projectId: string,
    type?: string,
  ): Promise<LabelWithChildren[]> {
    const rawType = type?.trim().toLowerCase();
    const isHierarchyFilter =
      rawType === 'root' ||
      rawType === 'parent' ||
      rawType === 'sub' ||
      rawType === 'child';
    const normalizedType = isHierarchyFilter
      ? rawType
      : normalizeLabelSubsystemType(type);

    const labels = await this.prisma.spaceLabel.findMany({
      where: {
        spaceId: projectId,
        ...(isHierarchyFilter
          ? normalizedType === 'root' || normalizedType === 'parent'
            ? { parentId: null }
            : { parentId: { not: null } }
          : normalizedType
            ? { type: normalizedType }
            : {}),
      },
      include: {
        children: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return labels.map(mapLabelWithChildren);
  }

  async findUserLabels(
    userId: string,
    type?: string,
    projectId?: string | null,
  ): Promise<Label[]> {
    const rawType = type?.trim().toLowerCase();
    const isHierarchyFilter =
      rawType === 'root' ||
      rawType === 'parent' ||
      rawType === 'sub' ||
      rawType === 'child';
    const normalizedType = isHierarchyFilter
      ? rawType
      : normalizeLabelSubsystemType(type);

    const effectiveSpaceId =
      projectId &&
      !['personal', 'me', 'user', 'null', 'undefined', 'default', ''].includes(
        projectId.trim().toLowerCase(),
      ) &&
      isUuid(projectId.trim())
        ? projectId.trim()
        : userId;
    const spaceFilter =
      projectId !== undefined ? { spaceId: effectiveSpaceId } : {};
    const labels = await this.prisma.spaceLabel.findMany({
      where: {
        createdById: userId,
        ...spaceFilter,
        ...(isHierarchyFilter
          ? normalizedType === 'root' || normalizedType === 'parent'
            ? { parentId: null }
            : { parentId: { not: null } }
          : normalizedType
            ? { type: normalizedType }
            : {}),
      },
      include: {
        children: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return labels.map(mapLabelWithChildren);
  }

  async findById(labelId: string): Promise<LabelWithChildren | null> {
    const label = await this.prisma.spaceLabel.findUnique({
      where: { id: labelId },
      include: {
        children: {
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
        parent: true,
      },
    });
    return label ? mapLabelWithChildren(label) : null;
  }

  async findByNameInProject(
    projectId: string,
    name: string,
    type?: string,
    excludeId?: string,
  ): Promise<Label | null> {
    const normalizedType = normalizeLabelSubsystemType(type);
    const label = await this.prisma.spaceLabel.findFirst({
      where: {
        spaceId: projectId,
        ...(normalizedType ? { type: normalizedType } : {}),
        name: { equals: name.trim(), mode: 'insensitive' },
        ...(excludeId && { id: { not: excludeId } }),
      },
    });
    return label ? mapLabel(label) : null;
  }

  async findProject(projectId: string): Promise<{ id: string } | null> {
    if (!isUuid(projectId)) return null;
    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { id: true },
    });
  }

  async getLastSortOrder(
    projectId: string,
    parentId?: string | null,
    type?: string,
  ): Promise<number | null> {
    const normalizedType = normalizeLabelSubsystemType(type);
    const lastLabel = await this.prisma.spaceLabel.findFirst({
      where: {
        spaceId: projectId,
        parentId: parentId || null,
        ...(normalizedType ? { type: normalizedType } : {}),
      },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });
    return lastLabel?.sortOrder ?? null;
  }

  async findDuplicate(params: {
    projectId: string | null;
    name: string;
    type?: string;
    parentId?: string | null;
    excludeId?: string;
    createdById?: string;
  }): Promise<Label | null> {
    const spaceId = params.projectId || params.createdById;
    const normalizedType = normalizeLabelSubsystemType(params.type);
    const label = await this.prisma.spaceLabel.findFirst({
      where: {
        ...(params.excludeId && { id: { not: params.excludeId } }),
        ...(params.createdById && { createdById: params.createdById }),
        ...(spaceId && { spaceId }),
        ...(normalizedType ? { type: normalizedType } : {}),
        name: { equals: params.name.trim(), mode: 'insensitive' },
        parentId: params.parentId ?? null,
      },
    });
    return label ? mapLabel(label) : null;
  }

  async create(
    data: Omit<Prisma.SpaceLabelUncheckedCreateInput, 'spaceId'> & {
      spaceId?: string;
      projectId?: string | null;
      type?: string;
    },
  ): Promise<Label> {
    const { projectId, spaceId, type, ...rest } = data;
    const effectiveSpaceId = spaceId || projectId || rest.createdById;
    const created = await this.prisma.spaceLabel.create({
      data: {
        ...rest,
        spaceId: effectiveSpaceId,
        type: normalizeLabelSubsystemType(type) || 'work_item',
      },
    });

    if (created.type === 'library' && this.prisma.libraryTag) {
      try {
        await this.upsertSyncedLibraryTag(created);
      } catch (err: unknown) {
        this.logger.warn(
          `Best-effort library_tags sync failed on label create: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return mapLabel(created);
  }

  private async upsertSyncedLibraryTag(label: {
    spaceId: string;
    name: string;
    color: string;
    createdById: string;
  }): Promise<void> {
    const normalized = label.name.trim().toLowerCase();
    if (!normalized) return;
    await this.prisma.libraryTag.upsert({
      where: {
        spaceId_normalizedName: {
          spaceId: label.spaceId,
          normalizedName: normalized,
        },
      },
      update: {
        name: label.name.trim(),
        color: label.color,
      },
      create: {
        spaceId: label.spaceId,
        name: label.name.trim(),
        normalizedName: normalized,
        color: label.color,
        createdById: label.createdById,
        type: 'manual',
      },
    });
  }

  private async deleteSyncedLibraryTags(
    spaceId: string,
    names: readonly string[],
  ): Promise<void> {
    if (!this.prisma.libraryTag || names.length === 0) return;
    const normalizedNames = Array.from(
      new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean)),
    );
    if (normalizedNames.length === 0) return;
    await this.prisma.libraryTag.deleteMany({
      where: {
        spaceId,
        normalizedName:
          normalizedNames.length === 1
            ? normalizedNames[0]
            : { in: normalizedNames },
      },
    });
  }

  async update(
    labelId: string,
    data: Prisma.SpaceLabelUncheckedUpdateInput & { type?: string },
  ): Promise<Label> {
    const before = await this.prisma.spaceLabel.findUnique({
      where: { id: labelId },
      select: { name: true, type: true, spaceId: true },
    });
    const updateData = { ...data };
    if (typeof updateData.type === 'string') {
      updateData.type =
        normalizeLabelSubsystemType(updateData.type) || updateData.type;
    }
    const updated = await this.prisma.spaceLabel.update({
      where: { id: labelId },
      data: updateData,
    });

    if (this.prisma.libraryTag) {
      try {
        if (before?.type === 'library' && updated.type !== 'library') {
          await this.deleteSyncedLibraryTags(updated.spaceId, [before.name]);
        } else if (updated.type === 'library') {
          await this.syncUpdatedLibraryTag(updated, before?.name);
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Best-effort library_tags sync failed on label update: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return mapLabel(updated);
  }

  private async syncUpdatedLibraryTag(
    updated: {
      spaceId: string;
      name: string;
      color: string;
      createdById: string;
    },
    previousName?: string,
  ): Promise<void> {
    const previousNormalized = (previousName ?? updated.name)
      .trim()
      .toLowerCase();
    const nextTrimmed = updated.name.trim();
    const nextNormalized = nextTrimmed.toLowerCase();
    if (!nextNormalized) return;

    const existing = await this.prisma.libraryTag.findFirst({
      where: {
        spaceId: updated.spaceId,
        OR: [
          { normalizedName: previousNormalized },
          { normalizedName: nextNormalized },
          { name: { equals: nextTrimmed, mode: 'insensitive' } },
        ],
      },
    });
    if (!existing) {
      await this.upsertSyncedLibraryTag(updated);
      return;
    }

    if (previousNormalized !== nextNormalized) {
      const targetConflict = await this.prisma.libraryTag.findFirst({
        where: {
          spaceId: updated.spaceId,
          normalizedName: nextNormalized,
          id: { not: existing.id },
        },
      });
      if (targetConflict) {
        await this.prisma.libraryTag.update({
          where: { id: targetConflict.id },
          data: { name: nextTrimmed, color: updated.color },
        });
        await this.prisma.libraryTag.deleteMany({
          where: { id: existing.id },
        });
        return;
      }
    }

    await this.prisma.libraryTag.update({
      where: { id: existing.id },
      data: {
        name: nextTrimmed,
        normalizedName: nextNormalized,
        color: updated.color,
      },
    });
  }

  async delete(labelId: string): Promise<Label> {
    const existingWithChildren =
      typeof this.prisma.spaceLabel.findUnique === 'function'
        ? await this.prisma.spaceLabel
            .findUnique({
              where: { id: labelId },
              select: {
                children: { select: { name: true, type: true } },
              },
            })
            .catch(() => null)
        : null;

    const deleted = await this.prisma.spaceLabel.delete({
      where: { id: labelId },
    });

    const libraryNamesToDelete: string[] = [];
    if (deleted.type === 'library') {
      libraryNamesToDelete.push(deleted.name);
    }
    for (const child of existingWithChildren?.children ?? []) {
      if (child.type === 'library' && child.name) {
        libraryNamesToDelete.push(child.name);
      }
    }

    if (libraryNamesToDelete.length > 0 && this.prisma.libraryTag) {
      try {
        await this.deleteSyncedLibraryTags(
          deleted.spaceId,
          libraryNamesToDelete,
        );
      } catch (err: unknown) {
        this.logger.warn(
          `Best-effort library_tags cleanup failed on label delete: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return mapLabel(deleted);
  }

  async reorder(projectId: string, updates: ReorderLabelItem[]): Promise<void> {
    await this.prisma.$transaction(
      updates.map((item) =>
        this.prisma.spaceLabel.updateMany({
          where: { id: item.id, spaceId: projectId },
          data: { sortOrder: item.sortOrder },
        }),
      ),
    );
  }

  async detachMultipleFromWorkItems(
    projectId: string,
    labelIds: string[],
    _labelNames?: string[],
  ): Promise<number> {
    const validLabelIds = Array.from(new Set(labelIds.filter(Boolean)));
    if (!validLabelIds.length) return 0;

    try {
      const result = await this.prisma.workItemLabelAssignment.deleteMany({
        where: {
          labelId: { in: validLabelIds },
          workItem: { projectId },
        },
      });
      return result.count;
    } catch (_err) {
      // Returning 0 avoids failing label deletion when join cleanup fails
      return 0;
    }
  }
}

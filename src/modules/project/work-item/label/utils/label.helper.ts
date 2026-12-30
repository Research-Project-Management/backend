import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { type RedisCacheService } from '@/core';
import {
  WORK_ITEM_REDIS_KEYS,
  invalidateWorkItemCache,
} from '@/modules/project/work-item/common/constants/redis.constant';
import type { LabelWithChildren } from '../dto/label.dto';

type LabelLookup = {
  findById(labelId: string): Promise<LabelWithChildren | null>;
};

export async function requireProjectLabel(
  repository: LabelLookup,
  projectId: string,
  labelId: string,
): Promise<LabelWithChildren> {
  const label = await repository.findById(labelId);
  if (!label) throw new NotFoundException('Label not found');
  if (label.spaceId && label.spaceId !== projectId) {
    throw new ForbiddenException('Label does not belong to this project');
  }
  return label;
}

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

/** Picks a default hex color from the shared label palette. */
export function pickDefaultLabelColor(): string {
  const paletteIndex = Math.floor(Math.random() * DEFAULT_LABEL_PALETTE.length);
  return DEFAULT_LABEL_PALETTE[paletteIndex];
}

/** Normalizes requested label filter/type strings while preserving hierarchy keywords. */
export function normalizeRequestedLabelType(
  type: string | undefined,
  normalizeSubsystem: (value?: string) => string | null | undefined,
): string | undefined {
  if (!type) return undefined;
  const rawType = type.trim().toLowerCase();
  if (
    rawType === 'root' ||
    rawType === 'parent' ||
    rawType === 'sub' ||
    rawType === 'child'
  ) {
    return rawType;
  }
  return normalizeSubsystem(type) || rawType;
}

/** Checks whether a raw spaceId token maps to personal user-owned labels. */
export function isPersonalLabelSpaceId(
  rawSpaceId: string | undefined,
  userId: string,
): boolean {
  if (!rawSpaceId || !rawSpaceId.trim()) return true;
  return rawSpaceId.trim().toLowerCase() === userId.trim().toLowerCase();
}

export interface ParentLabelRecord {
  id: string;
  spaceId?: string | null;
  createdById?: string | null;
  parentId?: string | null;
}

/**
 * Enforces single-level hierarchy and ownership scope constraints for parent labels
 * across both personal and project label namespaces.
 */
export function assertValidParentLabelRecord(
  parent: ParentLabelRecord | null | undefined,
  options: {
    scope: 'personal' | 'project';
    userId?: string;
    spaceId?: string;
    excludeLabelId?: string;
  },
): void {
  if (!parent) {
    throw new NotFoundException('Parent label not found');
  }
  if (options.scope === 'personal') {
    const isProjectScoped = Boolean(
      parent.spaceId && parent.spaceId !== parent.createdById,
    );
    if (isProjectScoped || parent.createdById !== options.userId) {
      throw new BadRequestException(
        'Parent label must belong to your personal labels',
      );
    }
  } else {
    if (parent.spaceId !== options.spaceId) {
      throw new BadRequestException(
        'Parent label must belong to the same project',
      );
    }
  }
  if (parent.parentId) {
    throw new BadRequestException(
      options.excludeLabelId
        ? 'Nesting is limited to 1 level deep. Target parent cannot be a sub-label.'
        : 'Nesting is limited to 1 level deep. Parent label cannot be a sub-label.',
    );
  }
}

export async function invalidateLabelCacheEntries(
  cache: RedisCacheService | undefined,
  userId?: string,
  projectId?: string,
  options?: { isLibraryType?: boolean },
): Promise<void> {
  if (!cache) return;
  const promises: Promise<unknown>[] = [];
  if (userId) {
    promises.push(cache.del(WORK_ITEM_REDIS_KEYS.labels(userId)));
  }
  if (projectId) {
    promises.push(
      cache.del(WORK_ITEM_REDIS_KEYS.projectLabels(projectId)),
      invalidateWorkItemCache(cache, { projectId }),
    );
    if (typeof cache.delPattern === 'function') {
      promises.push(
        cache.delPattern(`${WORK_ITEM_REDIS_KEYS.projectLabels(projectId)}:*`),
      );
    }
  }
  if (options?.isLibraryType) {
    const scopeKeys = projectId
      ? [projectId, `proj:${projectId}`]
      : userId
        ? [userId, `u:${userId}`]
        : [];
    const cacheWithIncr = cache as RedisCacheService & {
      incr?: (key: string) => Promise<number>;
    };
    for (const scopeKey of scopeKeys) {
      promises.push(cache.del(`library:${scopeKey}:tags:v0`));
      if (typeof cacheWithIncr.incr === 'function') {
        promises.push(cacheWithIncr.incr(`library:ver:scope:${scopeKey}`));
      }
      if (typeof cache.delPattern === 'function') {
        promises.push(cache.delPattern(`library:${scopeKey}:tags*`));
      }
    }
  }
  await Promise.all(promises);
}

export function hasLibraryLabelInHierarchy(
  type: string | null | undefined,
  children: ReadonlyArray<{ type?: string | null }> | undefined,
  normalizeSubsystem: (value?: string) => string | null | undefined,
): boolean {
  return (
    normalizeSubsystem(type ?? undefined) === 'library' ||
    Boolean(
      children?.some(
        (c) => normalizeSubsystem(c.type ?? undefined) === 'library',
      ),
    )
  );
}

export function assertMemberHasAllowedRole(
  role: string | null | undefined,
  allowedRoles: readonly string[],
): void {
  if (!role) {
    throw new ForbiddenException('You do not have access to this project');
  }
  if (!allowedRoles.includes(role)) {
    throw new ForbiddenException(
      'You do not have permission to perform this action',
    );
  }
}

export async function importLabelRowsBatch<TLabel>(
  rows: ReadonlyArray<{
    name?: string;
    type?: string;
    color?: string;
    description?: string;
  }>,
  options: {
    projectId: string;
    userId: string;
    initialSortOrder: number;
    normalizeType: (value?: string) => string | null | undefined;
    findByNameInProject: (
      projectId: string,
      name: string,
      type: string,
    ) => Promise<unknown>;
    createLabel: (data: {
      name: string;
      color: string;
      description: string | null;
      type: string;
      sortOrder: number;
      parentId: null;
      spaceId: string;
      createdById: string;
    }) => Promise<TLabel>;
  },
): Promise<{ createdLabels: TLabel[]; skipped: number; failed: number }> {
  const createdLabels: TLabel[] = [];
  let skipped = 0;
  let failed = 0;
  let nextSortOrder = options.initialSortOrder;

  for (const row of rows) {
    const trimmedName = row.name?.trim();
    if (!trimmedName) {
      failed += 1;
      continue;
    }
    const labelType = options.normalizeType(row.type) || 'work_item';
    try {
      const duplicate = await options.findByNameInProject(
        options.projectId,
        trimmedName,
        labelType,
      );
      if (duplicate) {
        skipped += 1;
        continue;
      }
      const label = await options.createLabel({
        name: trimmedName,
        color: row.color?.trim() || pickDefaultLabelColor(),
        description: row.description?.trim() || null,
        type: labelType,
        sortOrder: nextSortOrder,
        parentId: null,
        spaceId: options.projectId,
        createdById: options.userId,
      });
      nextSortOrder += 10000;
      createdLabels.push(label);
    } catch (_err) {
      // Count row failure individually so valid rows in the import batch proceed
      failed += 1;
    }
  }

  return { createdLabels, skipped, failed };
}

import { BadRequestException, NotFoundException } from '@nestjs/common';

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

/** Checks whether a raw projectId token maps to personal user-owned labels. */
export function isPersonalLabelProjectId(
  rawProjectId: string | undefined,
  userId: string,
): boolean {
  if (!rawProjectId) return true;
  const lower = rawProjectId.toLowerCase();
  return (
    ['personal', 'me', 'user', 'null', 'undefined', 'default', ''].includes(
      lower,
    ) || lower === userId.trim().toLowerCase()
  );
}

export interface ParentLabelRecord {
  id: string;
  projectId?: string | null;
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
    projectId?: string;
    excludeLabelId?: string;
  },
): void {
  if (!parent) {
    throw new NotFoundException('Parent label not found');
  }
  if (options.scope === 'personal') {
    if (parent.projectId || parent.createdById !== options.userId) {
      throw new BadRequestException(
        'Parent label must belong to your personal labels',
      );
    }
  } else {
    const parentProjectId = parent.projectId ?? parent.spaceId;
    if (parentProjectId !== options.projectId) {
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

import {
  isSavedSearchConditionGroupRecord,
  SavedSearchConditionGroup,
  SavedSearchScopeOptions,
} from '@/modules/library/catalog/types/catalog.types';
import { UpdateSavedSearchDto } from '@/modules/library/catalog/dto/saved-searches.dto';
import {
  asRecord,
  getStringField,
  normalizeProjectSpaceId,
} from '@/modules/library/core';

export function mergeConditionGroupOptions(
  conditions: SavedSearchConditionGroup,
  conjunction?: string | null,
  scopeOptions?: SavedSearchScopeOptions | null,
): SavedSearchConditionGroup {
  const effectiveConjunction =
    conjunction === 'OR' || conjunction === 'AND'
      ? conjunction
      : conditions.conjunction;
  const mergedScopeOptions =
    scopeOptions || conditions.scopeOptions
      ? {
          ...(conditions.scopeOptions ?? {}),
          ...(scopeOptions ?? {}),
        }
      : undefined;
  return {
    ...conditions,
    ...(effectiveConjunction ? { conjunction: effectiveConjunction } : {}),
    ...(mergedScopeOptions ? { scopeOptions: mergedScopeOptions } : {}),
  };
}

export function resolveSavedSearchProjectId(
  record: { spaceId?: string; createdById?: string },
  explicitProjectId?: string,
): string | undefined {
  const recordProjId =
    getStringField(asRecord(record), 'projectId') ??
    (record.spaceId && record.spaceId !== record.createdById
      ? record.spaceId
      : undefined);
  return normalizeProjectSpaceId(explicitProjectId || recordProjId);
}

export function resolveUpdatedSavedSearchConditions(
  dto: UpdateSavedSearchDto,
  existing: { conditions?: unknown; conjunction?: string | null },
): {
  effectiveDto: UpdateSavedSearchDto;
  effectiveConditions?: SavedSearchConditionGroup;
  invalidReason?: string;
} {
  let effectiveConditions: SavedSearchConditionGroup | undefined;
  if (dto.conditions !== undefined) {
    if (typeof dto.conditions !== 'object' || Array.isArray(dto.conditions)) {
      return {
        effectiveDto: dto,
        invalidReason:
          'Saved search conditions must be a valid condition group object',
      };
    }
    effectiveConditions = mergeConditionGroupOptions(
      dto.conditions,
      dto.conjunction ??
        (dto.conditions.conjunction ? undefined : existing.conjunction),
      dto.scopeOptions,
    );
  } else if (
    (dto.scopeOptions !== undefined || dto.conjunction !== undefined) &&
    isSavedSearchConditionGroupRecord(existing.conditions)
  ) {
    effectiveConditions = mergeConditionGroupOptions(
      existing.conditions,
      dto.conjunction ?? existing.conjunction,
      dto.scopeOptions,
    );
  }

  if (!effectiveConditions) {
    return { effectiveDto: dto };
  }

  return {
    effectiveConditions,
    effectiveDto: {
      ...dto,
      conditions: effectiveConditions,
      ...(effectiveConditions.conjunction === 'AND' ||
      effectiveConditions.conjunction === 'OR'
        ? { conjunction: effectiveConditions.conjunction }
        : {}),
    },
  };
}

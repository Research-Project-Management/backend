import { DomainBadRequestError } from '@/core/errors/domain-error';
import {
  SchemaValidationResult,
  CreatorHarmonizationChange,
  CreatorTypeDefinition,
  ItemFieldDefinition,
  SchemaRegistrySnapshot,
} from '@/modules/library/core/types/schema.types';
import {
  FIELD_ALIASES,
  REVERSE_FIELD_ALIASES,
  SCHEMA_V42_DATA,
} from '@/modules/library/core/types/schema.constants';
import {
  CreatorCreditInput,
  getEffectiveBaseFieldMap,
  getEffectiveReverseBaseFieldMap,
  getValidCreatorMapForType,
  normalizeCanonicalItemType,
} from '@/modules/library/core';
import {
  PRIVILEGED_INTERNAL_KEYS,
  SYSTEM_AND_TELEMETRY_KEYS,
  UNIVERSAL_FIELDS,
} from '@/modules/library/catalog/types/catalog.types';
import {
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

export function isCreatorCreditInputArray(
  value: unknown,
): value is CreatorCreditInput[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        entry === null || entry === undefined || typeof entry === 'object',
    )
  );
}

const CREATOR_SYNONYMS: Readonly<Record<string, string>> = {
  primary_author: 'author',
  primaryauthor: 'author',
  corresponding_author: 'author',
  correspondingauthor: 'author',
  first_author: 'author',
  firstauthor: 'author',
  co_author: 'author',
  coauthor: 'author',
  'co-author': 'author',
  advisor: 'contributor',
  supervisor: 'contributor',
  thesis_advisor: 'contributor',
  thesisadvisor: 'contributor',
};

const PRIMARY_CREATOR_ROLES = new Set([
  'author',
  'inventor',
  'director',
  'artist',
  'cartographer',
  'interviewee',
  'podcaster',
  'presenter',
  'programmer',
  'sponsor',
]);

/**
 * Pure bibliographic schema lookup and validation helpers (callable without NestJS DI or Redis).
 */
export function normalizeSchemaTypeKey(
  key: string,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): string {
  if (!key) return key;
  if (snapshot.itemTypes[key]) return key;
  const lower = key.toLowerCase();
  const found = Object.keys(snapshot.itemTypes).find(
    (k) => k.toLowerCase() === lower,
  );
  return found || key;
}

export function isSchemaValidItemType(
  itemType: string,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): boolean {
  if (!itemType) return false;
  const normalized = normalizeSchemaTypeKey(itemType, snapshot);
  return Object.prototype.hasOwnProperty.call(snapshot.itemTypes, normalized);
}

export function getSchemaOrderedFields(
  itemType: string,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): ItemFieldDefinition[] {
  const def = snapshot.itemTypes[normalizeSchemaTypeKey(itemType, snapshot)];
  return def ? [...def.fields] : [];
}

export function getSchemaValidCreatorTypes(
  itemType: string,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): CreatorTypeDefinition[] {
  const def = snapshot.itemTypes[normalizeSchemaTypeKey(itemType, snapshot)];
  return def ? [...def.creatorTypes] : [];
}

export function getSchemaPrimaryCreatorType(
  itemType: string,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): string {
  const def = snapshot.itemTypes[normalizeSchemaTypeKey(itemType, snapshot)];
  return def?.primaryCreatorType ?? 'author';
}

function validateSchemaItemType(
  rawType?: string | null,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): string {
  const normalized = normalizeCanonicalItemType(rawType, snapshot.itemTypes);
  if (!isSchemaValidItemType(normalized, snapshot)) {
    throw new DomainBadRequestError(
      `Invalid itemType '${rawType}'. Must be one of the registered bibliographic item types.`,
    );
  }
  return normalized;
}

export function validateAndHarmonizeSchemaCreators(
  itemType: string,
  creators?: CreatorCreditInput[],
  options?: {
    validCreatorTypes?: CreatorTypeDefinition[];
    primaryCreatorType?: string;
    onHarmonized?: (msg: string) => void;
  },
): {
  creators: CreatorCreditInput[];
  changes: CreatorHarmonizationChange[];
} {
  if (!Array.isArray(creators) || creators.length === 0) {
    return { creators: [], changes: [] };
  }

  const serviceCreatorTypes =
    options?.validCreatorTypes ?? getSchemaValidCreatorTypes(itemType);
  const validCreatorMap =
    Array.isArray(serviceCreatorTypes) && serviceCreatorTypes.length > 0
      ? new Map(
          serviceCreatorTypes.flatMap((c: CreatorTypeDefinition) => {
            const lower = c.creatorType.toLowerCase();
            const snake = c.creatorType
              .replace(/([A-Z])/g, '_$1')
              .toLowerCase();
            return [
              [lower, c.creatorType] as const,
              [snake, c.creatorType] as const,
            ];
          }),
        )
      : getValidCreatorMapForType(itemType);
  const primaryCreatorRaw =
    options?.primaryCreatorType ?? getSchemaPrimaryCreatorType(itemType);
  const primaryCreator =
    validCreatorMap.get(primaryCreatorRaw.toLowerCase()) || primaryCreatorRaw;

  const changes: CreatorHarmonizationChange[] = [];
  const harmonizedCreators = creators.map((c, index) => {
    if (!c || typeof c !== 'object') return c;
    const rawRole = (c.creatorType || 'author').trim();
    const lowerRole = rawRole.toLowerCase();
    const effectiveRole = CREATOR_SYNONYMS[lowerRole] ?? lowerRole;

    const canonicalRole =
      validCreatorMap.get(lowerRole) ?? validCreatorMap.get(effectiveRole);
    if (
      canonicalRole &&
      (canonicalRole === rawRole || lowerRole === effectiveRole)
    ) {
      return { ...c, creatorType: canonicalRole };
    }

    let targetRole = canonicalRole || primaryCreator;
    let reason: CreatorHarmonizationChange['reason'] = 'normalized-to-primary';

    const contributorCanonical = validCreatorMap.get('contributor');
    const isPrimaryLike = PRIMARY_CREATOR_ROLES.has(effectiveRole);
    if (!canonicalRole && !isPrimaryLike && index > 0 && contributorCanonical) {
      targetRole = contributorCanonical;
      reason = 'fallback-to-contributor';
    } else if (canonicalRole && effectiveRole === 'contributor') {
      targetRole = canonicalRole;
      reason = 'fallback-to-contributor';
    }

    const creatorName =
      c.fullName ||
      c.name ||
      [c.firstName, c.lastName].filter(Boolean).join(' ') ||
      `Creator #${index + 1}`;

    options?.onHarmonized?.(
      `[SchemaTrace] Harmonized creator '${creatorName}' from '${rawRole}' to '${targetRole}' for itemType '${itemType}' (${reason})`,
    );

    changes.push({
      index,
      originalName: creatorName,
      fromRole: rawRole,
      toRole: targetRole,
      reason,
    });

    return { ...c, creatorType: targetRole };
  });

  return { creators: harmonizedCreators, changes };
}

export function validateAndSanitizeSchemaFields(
  itemType: string,
  data: Record<string, unknown>,
  options?: {
    orderedFields?: ItemFieldDefinition[];
    onWarning?: (msg: string) => void;
  },
): {
  cleanFields: Record<string, unknown>;
  demotedToExtra: Record<string, unknown>;
  warnings: string[];
} {
  const orderedFields =
    options?.orderedFields ?? getSchemaOrderedFields(itemType);
  const validFields = new Set(
    orderedFields.map((f: ItemFieldDefinition) => f.key),
  );
  const typeBaseMap = getEffectiveBaseFieldMap(itemType);
  const typeReverseBaseMap = getEffectiveReverseBaseFieldMap(itemType);
  const mappedMediumField = typeBaseMap.medium;

  const cleanFields: Record<string, unknown> = {};
  const demotedToExtra: Record<string, unknown> = {};
  const warnings: string[] = [];

  const extraLines: string[] = [];
  const demotedExtraLines: string[] = [];
  if (typeof data.extra === 'string' && data.extra.trim()) {
    extraLines.push(data.extra.trim());
  }

  for (const [key, value] of Object.entries(data)) {
    if (PRIVILEGED_INTERNAL_KEYS.has(key)) continue;
    if (value === undefined || value === null || value === '') {
      cleanFields[key] = value;
      continue;
    }

    if (
      SYSTEM_AND_TELEMETRY_KEYS.has(key) ||
      UNIVERSAL_FIELDS.has(key) ||
      (key === 'type' &&
        typeof value === 'string' &&
        value.trim().toLowerCase() === itemType.toLowerCase())
    ) {
      cleanFields[key] = value;
      continue;
    }

    const canonicalAlias = FIELD_ALIASES[key] || REVERSE_FIELD_ALIASES[key];
    const mappedBase =
      typeBaseMap[key] ||
      typeReverseBaseMap[key] ||
      (canonicalAlias
        ? typeBaseMap[canonicalAlias] || typeReverseBaseMap[canonicalAlias]
        : undefined);

    const isValidDirect = validFields.has(key);
    const isValidAlias = Boolean(
      canonicalAlias && validFields.has(canonicalAlias),
    );
    const isValidMappedBase = Boolean(
      (mappedBase && validFields.has(mappedBase)) ||
      (key === 'type' &&
        mappedMediumField &&
        validFields.has(mappedMediumField)),
    );

    if (isValidDirect || isValidAlias || isValidMappedBase) {
      cleanFields[key] = value;
      continue;
    }

    demotedToExtra[key] = value;
    const warningMsg = `[SchemaTrace] Field '${key}' is not part of the bibliographic schema for itemType '${itemType}'; safely demoting to 'extra'`;
    options?.onWarning?.(warningMsg);
    warnings.push(warningMsg);

    if (
      !SYSTEM_AND_TELEMETRY_KEYS.has(key) &&
      (typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean')
    ) {
      const line = `${key}: ${value}`;
      if (!extraLines.some((l) => l.startsWith(`${key}:`)))
        extraLines.push(line);
      if (!demotedExtraLines.some((l) => l.startsWith(`${key}:`)))
        demotedExtraLines.push(line);
    }
  }

  if (isRecord(cleanFields.extraFields)) {
    const sanitizedExtraFields = {
      ...cleanFields.extraFields,
    };
    for (const pk of PRIVILEGED_INTERNAL_KEYS) delete sanitizedExtraFields[pk];
    cleanFields.extraFields = sanitizedExtraFields;
  }

  if (
    typeof cleanFields.author === 'string' &&
    cleanFields.author.trim() &&
    cleanFields.creators === undefined &&
    cleanFields.contributors === undefined &&
    cleanFields.authors === undefined
  ) {
    cleanFields.authors = [cleanFields.author.trim()];
  }

  if (demotedExtraLines.length > 0) {
    cleanFields.demotedExtraLines = demotedExtraLines;
    cleanFields.demotedToExtra = demotedToExtra;
  }

  if (data.extra !== undefined) {
    cleanFields.extra =
      data.extra === null || data.extra === '' ? '' : extraLines.join('\n');
  } else if (extraLines.length > 0) {
    cleanFields.extra = extraLines.join('\n');
  }

  return { cleanFields, demotedToExtra, warnings };
}

export function validateAndSanitizeSchemaItem(
  rawType: string | undefined | null,
  rawData: Record<string, unknown>,
  snapshot: SchemaRegistrySnapshot = SCHEMA_V42_DATA,
): SchemaValidationResult {
  const itemType = validateSchemaItemType(
    rawType ||
      getStringField(rawData, 'itemType') ||
      (typeof rawData.type === 'string' &&
      isSchemaValidItemType(rawData.type.trim(), snapshot)
        ? rawData.type.trim()
        : undefined),
    snapshot,
  );

  let creators: CreatorCreditInput[] | undefined;
  let changes: CreatorHarmonizationChange[] = [];
  if (rawData.creators !== undefined) {
    const harm = validateAndHarmonizeSchemaCreators(
      itemType,
      isCreatorCreditInputArray(rawData.creators)
        ? rawData.creators
        : undefined,
      {
        validCreatorTypes: getSchemaValidCreatorTypes(itemType, snapshot),
        primaryCreatorType: getSchemaPrimaryCreatorType(itemType, snapshot),
      },
    );
    creators = harm.creators;
    changes = harm.changes;
  }

  const hasExplicitItemType = Boolean(
    rawType || typeof rawData.itemType === 'string',
  );
  let resolvedTypeVal: string | null | undefined = itemType;
  if (rawData.type === null) {
    resolvedTypeVal = null;
  } else if (typeof rawData.type === 'string') {
    const trimmedType = rawData.type.trim();
    if (trimmedType === '') {
      resolvedTypeVal = '';
    } else if (
      trimmedType.toLowerCase() !== itemType.toLowerCase() &&
      (hasExplicitItemType || !isSchemaValidItemType(trimmedType, snapshot))
    ) {
      resolvedTypeVal = trimmedType;
    }
  }

  const dataWithCreators: Record<string, unknown> = {
    ...rawData,
    itemType,
    type: resolvedTypeVal,
    ...(rawData.creators !== undefined ? { creators } : {}),
  };

  const { cleanFields, demotedToExtra, warnings } =
    validateAndSanitizeSchemaFields(itemType, dataWithCreators, {
      orderedFields: getSchemaOrderedFields(itemType, snapshot),
    });

  if (rawData.creators === undefined) delete cleanFields.creators;

  return {
    valid: true,
    itemType,
    sanitizedItem: cleanFields,
    warnings,
    demotedToExtra,
    creatorChanges: changes,
  };
}

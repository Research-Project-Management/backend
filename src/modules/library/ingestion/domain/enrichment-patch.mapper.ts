type DomainLogger = { log(message: string): void; warn(message: string): void };

import {
  SCHEMA_V42_DATA,
  CANONICAL_BIBLIOGRAPHIC_COLUMN_AND_ALIAS_KEYS,
  FIELD_ALIASES,
  getPrimaryCreatorRoleForType,
  harmonizeBibliographicFields,
  isPaperLevelKeywordSource,
  isPlaceholderItemTitle,
  isPreprintVenue,
  isRejectedCitedIdentifier,
  LibraryItemSource,
  mergeExtraTextWithStatus,
  parseCreatorString,
  resolveCanonicalCreatorRole,
  resolveProviderFieldWeight,
  synchronizeVenueBaseFields,
  ItemProvenancePolicy,
  FieldProvenanceRecord,
  ICatalogFacade,
} from '@/modules/library/core';
import {
  isRecord,
  toSafeString,
  toStringArray,
} from '@/modules/library/core/domain/type-guards.domain';

const SYSTEM_UPDATE_FLAG_KEY = '__isSystemUpdate';
const SYSTEM_UPDATE_SOURCE_KEY = '__updateSource';

const REJECTABLE_IDENTIFIER_FIELDS = new Set([
  'doi',
  'DOI',
  'arxivId',
  'archiveId',
  'archiveID',
  'pmid',
  'PMID',
  'isbn',
  'ISBN',
]);

const SYSTEM_RESERVED_KEYS = new Set([
  'id',
  'userId',
  'projectId',
  'deletedAt',
  'createdAt',
  'updatedAt',
  'version',
  'citationCount',
  'referenceCount',
  'crossrefEnriched',
  'retractionStatus',
  'isRetracted',
]);

const TELEMETRY_ONLY_EXTRA_KEYS = new Set([
  'fieldProvenance',
  'lockedFields',
  'ingestionStatus',
  'verificationScore',
  'isVerified',
  'isFilenameTitle',
  'qualityScore',
  'engineUsed',
  'matchedSignals',
  'missingFields',
  'isSelfSufficient',
  'disambiguationWarning',
  'rejectedCitedDoi',
  'promptUploadPdf',
  'sourceProvider',
  'source',
  'sources',
  'originProvider',
  'canonicalId',
  'canonicalUrl',
  'resolvedAt',
  'warnings',
  'sourceUrl',
  'pdfFileId',
  'dismissedDuplicateIds',
  'mergedFromIds',
]);

const NON_SCALAR_ENRICH_KEYS = new Set([
  ...SYSTEM_RESERVED_KEYS,
  'title',
  'authors',
  'editors',
  'creators',
  'contributors',
  'keywords',
  'labels',
  'tags',
  'notes',
  'extraFields',
]);

const SCALAR_METADATA_FIELDS: string[] = Array.from(
  new Set([
    ...SCHEMA_V42_DATA.distinctFieldKeys,
    ...CANONICAL_BIBLIOGRAPHIC_COLUMN_AND_ALIAS_KEYS,
    ...Object.keys(FIELD_ALIASES),
    ...Object.values(FIELD_ALIASES),
  ]),
).filter((key) => !NON_SCALAR_ENRICH_KEYS.has(key));

const CONTROL_ONLY_OVERRIDE_KEYS = new Set(['attachOaPdf', 'saveSnapshot']);

export function sanitizeOverrides(
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  if (!overrides || typeof overrides !== 'object') return {};
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(overrides)) {
    if (!SYSTEM_RESERVED_KEYS.has(key) && !CONTROL_ONLY_OVERRIDE_KEYS.has(key))
      clean[key] = val;
  }
  return clean;
}

type CreatorLike = {
  creatorType?: string;
  role?: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  name?: string;
  fieldMode?: number;
  contributor?: {
    creatorType?: string;
    firstName?: string;
    lastName?: string;
    fullName?: string;
    name?: string;
    fieldMode?: number;
  };
};

function toCreatorLike(raw: unknown): CreatorLike {
  if (!isRecord(raw)) return {};
  const nested = isRecord(raw.contributor) ? raw.contributor : undefined;
  return {
    creatorType:
      typeof raw.creatorType === 'string' ? raw.creatorType : undefined,
    role: typeof raw.role === 'string' ? raw.role : undefined,
    firstName: typeof raw.firstName === 'string' ? raw.firstName : undefined,
    lastName: typeof raw.lastName === 'string' ? raw.lastName : undefined,
    fullName: typeof raw.fullName === 'string' ? raw.fullName : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    fieldMode: typeof raw.fieldMode === 'number' ? raw.fieldMode : undefined,
    contributor: nested
      ? {
          creatorType:
            typeof nested.creatorType === 'string'
              ? nested.creatorType
              : undefined,
          firstName:
            typeof nested.firstName === 'string' ? nested.firstName : undefined,
          lastName:
            typeof nested.lastName === 'string' ? nested.lastName : undefined,
          fullName:
            typeof nested.fullName === 'string' ? nested.fullName : undefined,
          name: typeof nested.name === 'string' ? nested.name : undefined,
          fieldMode:
            typeof nested.fieldMode === 'number' ? nested.fieldMode : undefined,
        }
      : undefined,
  };
}

function mergePreservedSecondaryContributors(
  incomingCreators: unknown[],
  existingCreatorList: unknown[],
  itemType: string,
): unknown[] {
  if (!incomingCreators.length || !existingCreatorList.length)
    return incomingCreators;
  const primaryRole = getPrimaryCreatorRoleForType(itemType);
  const preservedSecondary = existingCreatorList
    .map(toCreatorLike)
    .filter((c) => {
      const role =
        c.creatorType || c.role || c.contributor?.creatorType || 'author';
      return role !== 'author' && role !== primaryRole;
    });
  if (!preservedSecondary.length) return incomingCreators;
  const result = [...incomingCreators];
  const seenKeys = new Set(
    incomingCreators.map(toCreatorLike).map((c) => {
      const role = resolveCanonicalCreatorRole(
        c.creatorType || c.role || 'author',
        { itemType },
      );
      const full =
        c.fullName ||
        c.name ||
        [c.firstName, c.lastName].filter(Boolean).join(' ');
      return `${role}:${(full || '').toLowerCase()}`;
    }),
  );
  for (const sec of preservedSecondary) {
    const role = resolveCanonicalCreatorRole(
      sec.creatorType || sec.role || sec.contributor?.creatorType || 'author',
      { itemType },
    );
    let firstName = sec.firstName || sec.contributor?.firstName || '';
    let lastName = sec.lastName || sec.contributor?.lastName || '';
    const full =
      sec.fullName ||
      sec.name ||
      sec.contributor?.fullName ||
      sec.contributor?.name ||
      [firstName, lastName].filter(Boolean).join(' ');
    if (!firstName && !lastName && full) {
      const parsed = parseCreatorString(full, 0, role);
      firstName = parsed.firstName || '';
      lastName = parsed.lastName || '';
    }
    const dedupKey = `${role}:${full.toLowerCase()}`;
    if (full && !seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      const fieldMode = sec.fieldMode ?? sec.contributor?.fieldMode;
      result.push({
        orderIndex: result.length,
        creatorType: role,
        firstName,
        lastName,
        fullName: full,
        ...(fieldMode !== undefined ? { fieldMode } : {}),
      });
    }
  }
  return result;
}

function asObj(val: unknown): Record<string, unknown> {
  return isRecord(val) ? val : {};
}

function toProvenanceMap(val: unknown): Record<string, FieldProvenanceRecord> {
  if (!isRecord(val)) return {};
  const out: Record<string, FieldProvenanceRecord> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!isRecord(v)) continue;
    const rec: FieldProvenanceRecord = {};
    if (typeof v.source === 'string') rec.source = v.source;
    if (typeof v.sourceProvider === 'string') {
      rec.sourceProvider = v.sourceProvider;
    }
    if (typeof v.confidence === 'number') rec.confidence = v.confidence;
    if (typeof v.verified === 'boolean') rec.verified = v.verified;
    if (typeof v.isUserOverride === 'boolean') {
      rec.isUserOverride = v.isUserOverride;
    }
    if (typeof v.isFilenameTitle === 'boolean') {
      rec.isFilenameTitle = v.isFilenameTitle;
    }
    if (typeof v.updatedAt === 'string') rec.updatedAt = v.updatedAt;
    out[k] = rec;
  }
  return out;
}

function pickFirstString(...vals: unknown[]): string | undefined {
  for (const v of vals) if (typeof v === 'string' && v) return v;
  return undefined;
}

function resolveExistingExtraText(
  existingRec: Record<string, unknown> | null | undefined,
  existingExtraObj: Record<string, unknown>,
  existingMetaObj: Record<string, unknown>,
): string {
  for (const candidate of [
    existingRec?.extra,
    existingExtraObj.extra,
    existingMetaObj.extra,
  ]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return '';
}

function extractTagStr(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim();
  if (isRecord(entry)) {
    const nested = isRecord(entry.tag) ? entry.tag.name : entry.tag;
    const raw = nested ?? entry.name ?? entry.label;
    if (typeof raw === 'string') return raw.trim();
  }
  return '';
}

function extractPreservedManualTagStrings(
  existingRec: Record<string, unknown> | null | undefined,
): string[] {
  if (!existingRec) return [];
  const manualTags: string[] = [];
  const seen = new Set<string>();
  const candidates = [
    ...(Array.isArray(existingRec.itemTags) ? existingRec.itemTags : []),
    ...(Array.isArray(existingRec.typedTags) ? existingRec.typedTags : []),
    ...(Array.isArray(existingRec.tags) ? existingRec.tags : []),
  ];
  for (const entry of candidates) {
    if (!isRecord(entry)) continue;
    const nestedTag = isRecord(entry.tag) ? entry.tag : undefined;
    const isManual =
      entry.type === 'manual' ||
      entry.type === 0 ||
      (!entry.type && nestedTag?.type === 'manual');
    if (!isManual) continue;
    const rawName = extractTagStr(entry);
    if (!rawName) continue;
    const lower = rawName.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      manualTags.push(rawName);
    }
  }
  return manualTags;
}

function buildPatchProvenanceContext(
  existingRec: Record<string, unknown> | null | undefined,
  incomingExtraObj: Record<string, unknown>,
  extraLockedFields?: string[],
) {
  const existingMetaObj = asObj(existingRec?.metadata);
  const existingExtraObj = asObj(existingRec?.extraFields);
  const metaState =
    ItemProvenancePolicy.extractProvenanceState(existingMetaObj);
  const extraState =
    ItemProvenancePolicy.extractProvenanceState(existingExtraObj);
  const topState = ItemProvenancePolicy.extractProvenanceState(
    existingRec && typeof existingRec === 'object' ? existingRec : {},
  );
  const lockedSet = new Set<string>([
    ...(Array.isArray(extraLockedFields) ? extraLockedFields : []),
    ...toStringArray(existingRec?.lockedFields),
    ...topState.lockedSet,
    ...metaState.lockedSet,
    ...extraState.lockedSet,
  ]);
  const existingProvMap: Record<string, FieldProvenanceRecord> = {
    ...topState.provenanceMap,
    ...metaState.provenanceMap,
    ...extraState.provenanceMap,
    ...toProvenanceMap(existingRec?.provenance),
  };
  const incomingProvMap: Record<string, FieldProvenanceRecord> = {
    ...toProvenanceMap(incomingExtraObj.fieldProvenance),
    ...toProvenanceMap(incomingExtraObj.provenance),
  };
  const isFilenameTitle =
    existingExtraObj.isFilenameTitle === true ||
    existingMetaObj.isFilenameTitle === true;

  const findProv = (
    map: Record<string, FieldProvenanceRecord>,
    fieldKey: string,
  ): FieldProvenanceRecord | undefined => {
    const coupled = ItemProvenancePolicy.getCoupledFieldAliases(fieldKey);
    return map[fieldKey] ?? coupled.map((alias) => map[alias]).find(Boolean);
  };

  const isFieldLocked = (fieldKey: string): boolean => {
    const coupled = ItemProvenancePolicy.getCoupledFieldAliases(fieldKey);
    if (
      lockedSet.has(fieldKey) ||
      coupled.some((alias) => lockedSet.has(alias))
    )
      return true;
    const provenance = findProv(existingProvMap, fieldKey);
    return (
      Boolean(provenance?.isUserOverride) ||
      provenance?.source === 'UserOverride' ||
      provenance?.source === 'manual'
    );
  };

  return {
    existingMetaObj,
    existingExtraObj,
    lockedSet,
    existingProvMap,
    incomingProvMap,
    isFilenameTitle,
    findProv,
    isFieldLocked,
  };
}

export function buildEnrichmentPatch(
  existingRec: Record<string, unknown> | null | undefined,
  rawProposed: Record<string, unknown>,
): Record<string, unknown> {
  const resolvedType =
    pickFirstString(rawProposed.itemType, existingRec?.itemType) ||
    'journalArticle';
  const p = synchronizeVenueBaseFields(
    harmonizeBibliographicFields(rawProposed, {
      itemType: resolvedType,
      syncExtraFields: true,
    }),
    resolvedType,
  );
  const enrichPatch: Record<string, unknown> = {};
  const pExtraObj = asObj(p.extraFields);
  const {
    existingMetaObj,
    existingExtraObj,
    existingProvMap,
    incomingProvMap,
    isFilenameTitle,
    findProv,
    isFieldLocked,
  } = buildPatchProvenanceContext(existingRec, pExtraObj);

  const getExistingFieldAuthority = (fieldKey: string): number => {
    if (isFieldLocked(fieldKey)) return 1.0;
    const provenance = findProv(existingProvMap, fieldKey);
    if (!provenance) {
      if (fieldKey === 'title' && isFilenameTitle) return 0.25;
      const fallbackEngine = pickFirstString(
        existingExtraObj.engineUsed,
        existingMetaObj.engineUsed,
        existingExtraObj.sourceProvider,
        existingMetaObj.sourceProvider,
        existingExtraObj.source,
        existingMetaObj.source,
        existingRec?.source,
      );
      return fallbackEngine
        ? resolveProviderFieldWeight(fallbackEngine, fieldKey) * 0.9
        : 0.5;
    }
    if (
      provenance.isUserOverride ||
      provenance.source === 'UserOverride' ||
      provenance.source === 'manual'
    )
      return 1.0;
    return (
      resolveProviderFieldWeight(
        provenance.sourceProvider || provenance.source,
        fieldKey,
      ) *
      (typeof provenance.confidence === 'number' ? provenance.confidence : 0.9)
    );
  };

  const getIncomingFieldAuthority = (fieldKey: string): number => {
    const provenance = findProv(incomingProvMap, fieldKey);
    if (provenance)
      return (
        resolveProviderFieldWeight(
          provenance.sourceProvider || provenance.source,
          fieldKey,
        ) *
        (typeof provenance.confidence === 'number'
          ? provenance.confidence
          : 0.9)
      );
    const candidateSource = pickFirstString(
      pExtraObj.engineUsed,
      rawProposed.sourceProvider,
      pExtraObj.sourceProvider,
      rawProposed.source,
    );
    return candidateSource
      ? resolveProviderFieldWeight(candidateSource, fieldKey) * 0.9
      : 0.5;
  };

  const canUpgradeExistingField = (fieldKey: string): boolean => {
    if (isFieldLocked(fieldKey)) return false;
    const existingAuth = getExistingFieldAuthority(fieldKey);
    return (
      existingAuth < 0.95 &&
      getIncomingFieldAuthority(fieldKey) > existingAuth + 0.02
    );
  };

  const rejectedCitedDoi = pickFirstString(
    existingExtraObj.rejectedCitedDoi,
    existingMetaObj.rejectedCitedDoi,
    existingRec?.rejectedCitedDoi,
  );
  const maybeEnrich = (field: string, val: unknown) => {
    if (val == null || val === '' || isFieldLocked(field)) return;
    if (
      REJECTABLE_IDENTIFIER_FIELDS.has(field) &&
      Boolean(rejectedCitedDoi) &&
      isRejectedCitedIdentifier(val, rejectedCitedDoi)
    )
      return;
    const current =
      existingRec?.[field] !== undefined
        ? existingRec[field]
        : existingExtraObj[field] !== undefined
          ? existingExtraObj[field]
          : existingMetaObj[field];
    const isEmpty =
      current == null ||
      current === '' ||
      (Array.isArray(current) && current.length === 0);
    if (isEmpty || (current !== val && canUpgradeExistingField(field)))
      enrichPatch[field] = val;
  };

  if (p.title && !isPlaceholderItemTitle(p.title) && !isFieldLocked('title')) {
    const rawCurrentTitle = existingRec?.title;
    const currentTitle = (
      typeof rawCurrentTitle === 'string' || typeof rawCurrentTitle === 'number'
        ? String(rawCurrentTitle)
        : ''
    ).trim();
    const proposedTitleStr = toSafeString(p.title).trim();
    if (
      isPlaceholderItemTitle(currentTitle) ||
      isFilenameTitle ||
      (currentTitle !== proposedTitleStr && canUpgradeExistingField('title'))
    ) {
      enrichPatch['title'] = p.title;
    }
  }

  for (const field of SCALAR_METADATA_FIELDS) {
    if (field === 'extra') {
      const existingExtraText = resolveExistingExtraText(
        existingRec,
        existingExtraObj,
        existingMetaObj,
      );
      if (
        existingExtraText.length > 0 &&
        typeof p.extra === 'string' &&
        p.extra.trim().length > 0
      ) {
        const { merged, addedNewLine } = mergeExtraTextWithStatus(
          existingExtraText,
          p.extra,
        );
        if (addedNewLine) enrichPatch['extra'] = merged;
        continue;
      }
    }
    maybeEnrich(field, p[field]);
  }

  if (Object.keys(pExtraObj).length > 0) {
    const mergedExtra: Record<string, unknown> = {
      ...existingMetaObj,
      ...existingExtraObj,
    };
    let extraChanged = false;
    for (const [efKey, efVal] of Object.entries(pExtraObj)) {
      if (
        efVal == null ||
        efVal === '' ||
        efKey === 'fieldProvenance' ||
        efKey === 'lockedFields' ||
        isFieldLocked(efKey)
      )
        continue;
      if (
        mergedExtra[efKey] == null ||
        mergedExtra[efKey] === '' ||
        (mergedExtra[efKey] !== efVal && canUpgradeExistingField(efKey))
      ) {
        mergedExtra[efKey] = efVal;
        extraChanged = true;
      }
      if (!TELEMETRY_ONLY_EXTRA_KEYS.has(efKey)) maybeEnrich(efKey, efVal);
    }
    if (extraChanged) enrichPatch['extraFields'] = mergedExtra;
  }

  const asOptArr = (v: unknown): unknown[] | undefined =>
    Array.isArray(v) ? v : undefined;
  const existingCreators = asOptArr(
    existingRec?.creators || existingRec?.contributors,
  );
  const existingAuthors = asOptArr(existingRec?.authors || existingCreators);
  const existingEditors = asOptArr(existingRec?.editors);
  const existingKeywords = asOptArr(
    existingRec?.keywords ||
      existingRec?.labels ||
      existingRec?.tags ||
      existingRec?.itemTags,
  );
  const pAuthors = asOptArr(p.authors);
  const pEditors = asOptArr(p.editors);
  const pCreators = asOptArr(p.creators);
  const pKeywords = asOptArr(p.keywords || p.tags);

  if (
    pAuthors?.length &&
    !isFieldLocked('authors') &&
    (!existingAuthors?.length ||
      (canUpgradeExistingField('authors') &&
        pAuthors.length >= existingAuthors.length))
  ) {
    enrichPatch['authors'] = pAuthors;
  }
  if (
    pEditors?.length &&
    !isFieldLocked('editors') &&
    (!existingEditors?.length ||
      (canUpgradeExistingField('editors') &&
        pEditors.length >= existingEditors.length))
  ) {
    enrichPatch['editors'] = pEditors;
  }
  if (
    pCreators?.length &&
    !isFieldLocked('creators') &&
    (!existingCreators?.length ||
      (canUpgradeExistingField('creators') &&
        pCreators.length >= existingCreators.length))
  ) {
    const existingCreatorList = [
      ...(Array.isArray(existingRec?.creators) ? existingRec.creators : []),
      ...(Array.isArray(existingRec?.contributors)
        ? existingRec.contributors
        : []),
    ];
    enrichPatch['creators'] = mergePreservedSecondaryContributors(
      pCreators,
      existingCreatorList,
      resolvedType,
    );
  }
  if (pKeywords?.length && !isFieldLocked('tags')) {
    const existingTagProv =
      findProv(existingProvMap, 'tags') ??
      findProv(existingProvMap, 'keywords');
    const rawProposedProv = toProvenanceMap(rawProposed.provenance);
    const incomingTagProv =
      findProv(incomingProvMap, 'tags') ??
      findProv(incomingProvMap, 'keywords') ??
      findProv(rawProposedProv, 'tags') ??
      findProv(rawProposedProv, 'keywords');
    const existingTagSource =
      existingTagProv?.sourceProvider || existingTagProv?.source;
    const incomingTagSource =
      incomingTagProv?.sourceProvider ||
      incomingTagProv?.source ||
      pickFirstString(
        pExtraObj.engineUsed,
        rawProposed.sourceProvider,
        pExtraObj.sourceProvider,
        rawProposed.source,
      );
    const shouldReplaceJournalSubjectTags =
      Boolean(
        existingTagSource && !isPaperLevelKeywordSource(existingTagSource),
      ) &&
      Boolean(
        incomingTagSource && isPaperLevelKeywordSource(incomingTagSource),
      );
    const existingTagStrings = shouldReplaceJournalSubjectTags
      ? extractPreservedManualTagStrings(existingRec)
      : (existingKeywords ?? []).map(extractTagStr).filter(Boolean);
    const incomingTagStrings = pKeywords.map(extractTagStr).filter(Boolean);
    const seenLower = new Set(existingTagStrings.map((t) => t.toLowerCase()));
    const mergedKeywords = [...existingTagStrings];
    let addedNewKeyword =
      shouldReplaceJournalSubjectTags && incomingTagStrings.length > 0;
    for (const kw of incomingTagStrings) {
      const lower = kw.toLowerCase();
      if (!seenLower.has(lower)) {
        seenLower.add(lower);
        mergedKeywords.push(kw);
        addedNewKeyword = true;
      }
    }
    if (
      addedNewKeyword ||
      (!existingTagStrings.length && mergedKeywords.length > 0)
    ) {
      const cappedKeywords = mergedKeywords.slice(0, 25);
      enrichPatch['keywords'] = cappedKeywords;
      enrichPatch['labels'] = cappedKeywords;
      enrichPatch['tags'] = cappedKeywords;
    }
  }
  if (
    typeof rawProposed.isRetracted === 'boolean' &&
    !isFieldLocked('isRetracted')
  ) {
    if (rawProposed.isRetracted || existingRec?.isRetracted == null) {
      enrichPatch['isRetracted'] = rawProposed.isRetracted;
      if (rawProposed.retractionCheckedAt !== undefined) {
        enrichPatch['retractionCheckedAt'] = rawProposed.retractionCheckedAt;
      }
      if (rawProposed.retractionNature !== undefined) {
        enrichPatch['retractionNature'] = rawProposed.retractionNature;
      }
      if (rawProposed.retractionDetails !== undefined) {
        enrichPatch['retractionDetails'] = rawProposed.retractionDetails;
      }
    }
  } else if (
    rawProposed.retractionCheckedAt !== undefined &&
    existingRec?.retractionCheckedAt == null &&
    !isFieldLocked('isRetracted')
  ) {
    enrichPatch['retractionCheckedAt'] = rawProposed.retractionCheckedAt;
  }
  if (
    typeof rawProposed.citationCount === 'number' &&
    !isFieldLocked('citationCount')
  ) {
    if (
      existingRec?.citationCount == null ||
      rawProposed.citationCount > Number(existingRec.citationCount)
    )
      enrichPatch['citationCount'] = rawProposed.citationCount;
  }
  if (
    typeof rawProposed.referenceCount === 'number' &&
    !isFieldLocked('referenceCount')
  ) {
    if (
      existingRec?.referenceCount == null ||
      rawProposed.referenceCount > Number(existingRec.referenceCount)
    )
      enrichPatch['referenceCount'] = rawProposed.referenceCount;
  }

  const enrichedFieldKeys = Object.keys(enrichPatch).filter(
    (k) => k !== 'extraFields' && !k.startsWith('__'),
  );
  if (
    enrichedFieldKeys.length > 0 ||
    enrichPatch['extraFields'] !== undefined
  ) {
    const candidateSource = pickFirstString(
      pExtraObj.engineUsed,
      rawProposed.sourceProvider,
    );
    const nextProvMap: Record<string, FieldProvenanceRecord> = {
      ...existingProvMap,
    };
    let provUpdated = false;
    for (const fKey of enrichedFieldKeys) {
      if (isFieldLocked(fKey)) continue;
      const coupledAliases = ItemProvenancePolicy.getCoupledFieldAliases(fKey);
      const incomingProv = findProv(incomingProvMap, fKey);
      const stampedProv: FieldProvenanceRecord | undefined = incomingProv
        ? {
            ...incomingProv,
            ...(fKey === 'title' ? { isFilenameTitle: false } : {}),
          }
        : candidateSource
          ? {
              source: candidateSource,
              sourceProvider: candidateSource,
              confidence: 0.9,
              verified: Boolean(pExtraObj.isVerified ?? true),
              ...(fKey === 'title' ? { isFilenameTitle: false } : {}),
            }
          : undefined;
      if (stampedProv) {
        nextProvMap[fKey] = stampedProv;
        for (const alias of coupledAliases)
          if (!isFieldLocked(alias)) nextProvMap[alias] = stampedProv;
        provUpdated = true;
      }
    }
    if (provUpdated || enrichPatch['title'] !== undefined) {
      const targetExtra = isRecord(enrichPatch['extraFields'])
        ? enrichPatch['extraFields']
        : { ...existingMetaObj, ...existingExtraObj };
      if (provUpdated) targetExtra.fieldProvenance = nextProvMap;
      if (enrichPatch['title'] !== undefined)
        targetExtra.isFilenameTitle = false;
      enrichPatch['extraFields'] = targetExtra;
    }
    enrichPatch[SYSTEM_UPDATE_FLAG_KEY] = true;
    enrichPatch[SYSTEM_UPDATE_SOURCE_KEY] = 'ingestion.enrich';
  }
  return enrichPatch;
}

export function buildReResolvePatch(
  existingRec: Record<string, unknown>,
  resolvedMetadata: Record<string, unknown>,
  options?: { fields?: string[]; lockedFields?: string[] },
): { updateData: Record<string, unknown>; updatedFields: string[] } {
  const effectiveItemType =
    pickFirstString(
      resolvedMetadata.itemType,
      existingRec.itemType,
      existingRec.type,
    ) || 'journalArticle';
  const m: Record<string, unknown> = synchronizeVenueBaseFields(
    harmonizeBibliographicFields(
      {
        ...resolvedMetadata,
        extraFields: { ...asObj(resolvedMetadata.extraFields) },
      },
      { itemType: effectiveItemType, syncExtraFields: true },
    ),
    effectiveItemType,
  );

  const updateData: Record<string, unknown> = {};
  const updatedFields: string[] = [];
  const allowedFieldSet =
    Array.isArray(options?.fields) && options.fields.length > 0
      ? new Set(options.fields)
      : null;
  const mExtraObj = asObj(m.extraFields);
  const resolvedSource =
    pickFirstString(
      mExtraObj.engineUsed,
      resolvedMetadata.sourceProvider,
      resolvedMetadata.source,
    ) || 'CrossRef';
  const {
    existingMetaObj,
    existingExtraObj,
    lockedSet,
    existingProvMap,
    incomingProvMap,
    isFilenameTitle,
    findProv,
  } = buildPatchProvenanceContext(
    existingRec,
    mExtraObj,
    options?.lockedFields,
  );

  const getExistingValue = (fieldName: string): unknown => {
    for (const k of [
      fieldName,
      ...ItemProvenancePolicy.getCoupledFieldAliases(fieldName),
    ]) {
      for (const container of [
        existingRec,
        existingExtraObj,
        existingMetaObj,
      ]) {
        const v = container[k];
        if (
          v !== undefined &&
          v !== null &&
          v !== '' &&
          (!Array.isArray(v) || v.length > 0)
        )
          return v;
      }
    }
    return undefined;
  };

  const getExistingProvAuthority = (fieldKey: string): number => {
    if (fieldKey === 'title' && isFilenameTitle) return 0.25;
    const provenance = findProv(existingProvMap, fieldKey);
    const src = provenance?.sourceProvider || provenance?.source;
    return provenance && src
      ? resolveProviderFieldWeight(src, fieldKey) *
          (typeof provenance.confidence === 'number'
            ? provenance.confidence
            : 0.9)
      : 0;
  };

  const getIncomingProvAuthority = (fieldKey: string): number => {
    const provenance = findProv(incomingProvMap, fieldKey);
    const src =
      provenance?.sourceProvider || provenance?.source || resolvedSource;
    return (
      resolveProviderFieldWeight(src, fieldKey) *
      (provenance && typeof provenance.confidence === 'number'
        ? provenance.confidence
        : 0.95)
    );
  };

  const rejectedCitedDoi = pickFirstString(
    existingExtraObj.rejectedCitedDoi,
    existingMetaObj.rejectedCitedDoi,
    existingRec.rejectedCitedDoi,
  );
  const applyField = (fieldName: string, value: unknown) => {
    const coupled = ItemProvenancePolicy.getCoupledFieldAliases(fieldName);
    if (
      lockedSet.has(fieldName) ||
      coupled.some((alias) => lockedSet.has(alias))
    )
      return;
    if (allowedFieldSet && !allowedFieldSet.has(fieldName)) return;
    if (
      REJECTABLE_IDENTIFIER_FIELDS.has(fieldName) &&
      Boolean(rejectedCitedDoi) &&
      isRejectedCitedIdentifier(value, rejectedCitedDoi)
    )
      return;
    if (!allowedFieldSet) {
      const existingVal = getExistingValue(fieldName);
      if (existingVal !== undefined) {
        if (
          (fieldName === 'publicationTitle' ||
            fieldName === 'journal' ||
            fieldName === 'venue') &&
          typeof existingVal === 'string' &&
          !isPreprintVenue(existingVal) &&
          typeof value === 'string' &&
          isPreprintVenue(value)
        )
          return;
        const existingAuth = getExistingProvAuthority(fieldName);
        if (
          existingAuth > 0 &&
          getIncomingProvAuthority(fieldName) + 0.05 < existingAuth
        )
          return;
      }
    }
    if (value !== undefined && value !== null && value !== '') {
      updateData[fieldName] = value;
      if (!updatedFields.includes(fieldName)) updatedFields.push(fieldName);
    }
  };

  if (
    m.title &&
    !isPlaceholderItemTitle(toSafeString(m.title)) &&
    m.title !== existingRec.title
  )
    applyField('title', m.title);

  const primaryRole = getPrimaryCreatorRoleForType(effectiveItemType);
  let resolvedCreators:
    | Array<{
        orderIndex: number;
        creatorType: string;
        firstName: string;
        lastName: string;
        fullName: string;
        fieldMode?: number;
      }>
    | undefined;

  if (Array.isArray(m.creators) && m.creators.length > 0) {
    resolvedCreators = m.creators.map(toCreatorLike).map((c, index) => ({
      orderIndex: index,
      creatorType: resolveCanonicalCreatorRole(c.creatorType, {
        itemType: effectiveItemType,
      }),
      firstName: c.firstName || '',
      lastName: c.lastName || '',
      fullName:
        c.fullName ||
        c.name ||
        [c.firstName, c.lastName].filter(Boolean).join(' '),
      ...(c.fieldMode !== undefined ? { fieldMode: c.fieldMode } : {}),
    }));
  } else if (Array.isArray(m.authors) && m.authors.length > 0) {
    resolvedCreators = toStringArray(m.authors).map(
      (authorStr: string, index: number) => {
        const parsed = parseCreatorString(authorStr, index, primaryRole);
        return {
          orderIndex: index,
          creatorType: primaryRole,
          firstName: parsed.firstName || '',
          lastName: parsed.lastName || '',
          fullName: parsed.fullName || authorStr,
          ...(parsed.fieldMode !== undefined
            ? { fieldMode: parsed.fieldMode }
            : {}),
        };
      },
    );
  }

  if (resolvedCreators && resolvedCreators.length > 0) {
    const existingCreatorList = [
      ...(Array.isArray(existingRec.creators) ? existingRec.creators : []),
      ...(Array.isArray(existingRec.contributors)
        ? existingRec.contributors
        : []),
    ];
    applyField(
      'creators',
      mergePreservedSecondaryContributors(
        resolvedCreators,
        existingCreatorList,
        effectiveItemType,
      ),
    );
  }

  if (m.publicationDate) {
    applyField('date', m.publicationDate);
    applyField('publicationDate', m.publicationDate);
  } else if (m.year) {
    applyField('date', toSafeString(m.year));
  }
  if (m.year) applyField('year', m.year);
  if (m.journal || m.publicationTitle)
    applyField('publicationTitle', m.journal || m.publicationTitle);
  if (m.abstract || m.abstractNote) {
    applyField('abstractNote', m.abstract || m.abstractNote);
    applyField('abstract', m.abstract || m.abstractNote);
  }

  const rawExistingTags =
    existingRec.tags ||
    existingRec.keywords ||
    existingRec.labels ||
    existingRec.itemTags;
  const existingTags = Array.isArray(rawExistingTags)
    ? rawExistingTags
    : undefined;
  const rawResolvedTags = m.tags || m.keywords || m.labels;
  const resolvedTags = Array.isArray(rawResolvedTags)
    ? rawResolvedTags
    : undefined;
  const existingTagProv =
    findProv(existingProvMap, 'tags') ?? findProv(existingProvMap, 'keywords');
  const existingTagSource =
    existingTagProv?.sourceProvider || existingTagProv?.source;
  const incomingTagProv =
    findProv(incomingProvMap, 'tags') ?? findProv(incomingProvMap, 'keywords');
  const incomingTagSource =
    incomingTagProv?.sourceProvider ||
    incomingTagProv?.source ||
    resolvedSource;
  const canUpgradeSubjectTags =
    Boolean(
      existingTagSource && !isPaperLevelKeywordSource(existingTagSource),
    ) &&
    Boolean(incomingTagSource && isPaperLevelKeywordSource(incomingTagSource));
  if (
    Array.isArray(resolvedTags) &&
    resolvedTags.length > 0 &&
    (!Array.isArray(existingTags) ||
      existingTags.length === 0 ||
      canUpgradeSubjectTags)
  ) {
    const preservedManual = canUpgradeSubjectTags
      ? extractPreservedManualTagStrings(existingRec)
      : [];
    const seenLower = new Set(preservedManual.map((t) => t.toLowerCase()));
    const mergedResolved: unknown[] = [...preservedManual];
    for (const rt of resolvedTags) {
      const str = extractTagStr(rt);
      const lower = str.toLowerCase();
      if (str && !seenLower.has(lower)) {
        seenLower.add(lower);
        mergedResolved.push(rt);
      }
    }
    applyField('tags', mergedResolved);
    applyField('keywords', mergedResolved);
  }

  const handledKeys = new Set([
    'title',
    'creators',
    'authors',
    'editors',
    'contributors',
    'publicationDate',
    'date',
    'year',
    'publicationTitle',
    'journal',
    'abstract',
    'abstractNote',
    'tags',
    'keywords',
    'labels',
    'itemTags',
    'typedTags',
    'extraFields',
    'notes',
    'provenance',
  ]);

  for (const [key, val] of Object.entries(m)) {
    if (handledKeys.has(key) || TELEMETRY_ONLY_EXTRA_KEYS.has(key)) continue;
    if (
      val === undefined ||
      val === null ||
      val === '' ||
      (Array.isArray(val) && val.length === 0)
    )
      continue;
    if (key === 'extra' && typeof val === 'string') {
      const existingExtraText = resolveExistingExtraText(
        existingRec,
        existingExtraObj,
        existingMetaObj,
      );
      if (existingExtraText.length > 0) {
        applyField(
          'extra',
          mergeExtraTextWithStatus(existingExtraText, val).merged,
        );
        continue;
      }
    }
    applyField(key, val);
  }

  const mExtra = Object.keys(mExtraObj).length > 0 ? mExtraObj : undefined;
  const mergedExtraFields: Record<string, unknown> = {
    ...existingMetaObj,
    ...existingExtraObj,
  };
  let extraModified = false;
  if (mExtra) {
    for (const [efKey, efVal] of Object.entries(mExtra)) {
      if (lockedSet.has(efKey) || efKey === 'lockedFields') continue;
      if (efVal !== undefined && efVal !== null && efVal !== '') {
        mergedExtraFields[efKey] = efVal;
        extraModified = true;
        if (!TELEMETRY_ONLY_EXTRA_KEYS.has(efKey)) applyField(efKey, efVal);
      }
    }
  }

  if (updatedFields.length > 0) {
    const nextProvMap: Record<string, FieldProvenanceRecord> = {
      ...existingProvMap,
      ...incomingProvMap,
    };
    for (const fKey of updatedFields) {
      if (lockedSet.has(fKey) || TELEMETRY_ONLY_EXTRA_KEYS.has(fKey)) continue;
      if (!incomingProvMap[fKey]) {
        nextProvMap[fKey] = {
          source: resolvedSource,
          sourceProvider: resolvedSource,
          confidence: 0.95,
          verified: true,
          ...(fKey === 'title' ? { isFilenameTitle: false } : {}),
        };
      }
    }
    mergedExtraFields.fieldProvenance = nextProvMap;
    if (updatedFields.includes('title'))
      mergedExtraFields.isFilenameTitle = false;
    updateData.extraFields = mergedExtraFields;
    updateData[SYSTEM_UPDATE_FLAG_KEY] = true;
    updateData[SYSTEM_UPDATE_SOURCE_KEY] = 'ingestion.re_resolve';
  } else if (extraModified) {
    updateData.extraFields = mergedExtraFields;
  }

  return { updateData, updatedFields };
}

export function mapPayloadToSource(kind: string): LibraryItemSource {
  return (
    ({ IDENTIFIER: 'doi', RECORD: 'bibtex', URL: 'url', FILE: 'pdf' } as const)[
      kind
    ] ?? 'manual'
  );
}

export async function materializeDeduplicatedNotes(params: {
  catalogFacade?: ICatalogFacade;
  userId: string;
  projectId?: string;
  itemId: string;
  notes?: unknown[];
  createdItem?: Record<string, unknown> | null;
  logger?: DomainLogger;
}): Promise<void> {
  const {
    catalogFacade,
    userId,
    projectId,
    itemId,
    notes,
    createdItem,
    logger,
  } = params;
  if (!Array.isArray(notes) || notes.length === 0 || !catalogFacade?.createNote)
    return;

  const existingNotes = Array.isArray(createdItem?.notes)
    ? createdItem.notes
    : Array.isArray(createdItem?.notesList)
      ? createdItem.notesList
      : [];
  if (
    (existingNotes.length === 0 &&
      typeof createdItem?.noteCount === 'number' &&
      createdItem.noteCount > 0) ||
    (existingNotes.length >= notes.length &&
      typeof createdItem?.noteCount === 'number' &&
      createdItem.noteCount >= notes.length)
  ) {
    return;
  }

  const seenContents = new Set<string>();
  for (const existingNote of existingNotes) {
    if (typeof existingNote === 'string' && existingNote.trim()) {
      seenContents.add(existingNote.trim().toLowerCase());
    } else if (isRecord(existingNote)) {
      const txt =
        existingNote.contentMd ?? existingNote.content ?? existingNote.note;
      if (typeof txt === 'string' && txt.trim())
        seenContents.add(txt.trim().toLowerCase());
    }
  }

  for (const noteItem of notes) {
    const noteObj = isRecord(noteItem) ? noteItem : undefined;
    const rawContent = noteObj?.content;
    const rawNoteSource = noteObj?.source;
    const noteSource =
      typeof rawNoteSource === 'string' || typeof rawNoteSource === 'number'
        ? String(rawNoteSource)
        : '';
    const noteContent =
      typeof noteItem === 'string'
        ? noteItem
        : typeof rawContent === 'string'
          ? rawContent
          : '';
    const trimmed = noteContent.trim();
    if (!trimmed || seenContents.has(trimmed.toLowerCase())) continue;
    seenContents.add(trimmed.toLowerCase());

    try {
      await catalogFacade.createNote(userId, {
        itemId,
        contentMd: trimmed,
        title: noteSource || 'Imported Note',
        spaceId: projectId,
        createdById: userId,
      });
      logger?.log(
        `[NOTE] Created note for item ${itemId} (source: ${noteSource || 'unknown'})`,
      );
    } catch (err: unknown) {
      logger?.warn(
        `[NOTE] Failed to create note for item ${itemId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

export async function executeDuplicateItemEnrichment<
  TItem extends Record<string, unknown> & { id: string },
>(params: {
  catalogFacade?: ICatalogFacade;
  userId: string;
  projectId?: string;
  existingItem: TItem;
  candidateData: Record<string, unknown>;
  collectionIds?: string[];
  sideEffects?: {
    saveItemMetadataSnapshot?: (
      itemId: string,
      metadata: Record<string, unknown>,
    ) => Promise<unknown>;
    syncRelationsForCommittedItem?: (
      itemId: string,
      metadata: Record<string, unknown>,
      scope: { userId: string; projectId?: string },
    ) => Promise<unknown>;
    materializeNotes?: (
      userId: string,
      projectId: string | undefined,
      itemId: string,
      notes?: unknown[],
      createdItem?: Record<string, unknown> | null,
    ) => Promise<unknown>;
  };
  logger?: DomainLogger;
}): Promise<{
  item: TItem & { wasPreExistingMatch: true };
  patchedFields: string[];
}> {
  const {
    catalogFacade,
    userId,
    projectId,
    existingItem,
    candidateData,
    collectionIds,
    sideEffects,
    logger,
  } = params;
  let resultItem: TItem = existingItem;
  let patchedFields: string[] = [];

  if (catalogFacade?.updateItem) {
    try {
      const patch = buildEnrichmentPatch(existingItem, candidateData);
      patchedFields = Object.keys(patch);
      if (patchedFields.length > 0) {
        const updated = await catalogFacade.updateItem<TItem>(
          userId,
          existingItem.id,
          patch,
          { spaceId: projectId },
        );
        if (updated) resultItem = updated;
      }
    } catch (enrichErr: unknown) {
      logger?.warn(
        `Failed to enrich pre-matched item ${existingItem.id}: ${enrichErr instanceof Error ? enrichErr.message : String(enrichErr)}`,
      );
    }
  }

  const existingRec: Record<string, unknown> = existingItem;
  const rawNotes = Array.isArray(candidateData.notes)
    ? candidateData.notes
    : undefined;
  const rawColIds =
    collectionIds ??
    (Array.isArray(candidateData.collectionIds)
      ? toStringArray(candidateData.collectionIds)
      : undefined);
  const uniqueCollectionIds =
    Array.isArray(rawColIds) &&
    rawColIds.length > 0 &&
    catalogFacade?.assignItemsToCollection
      ? Array.from(new Set(rawColIds.filter(Boolean)))
      : [];

  try {
    await Promise.all([
      sideEffects?.saveItemMetadataSnapshot?.(existingItem.id, candidateData),
      sideEffects?.syncRelationsForCommittedItem?.(
        existingItem.id,
        candidateData,
        { userId, projectId },
      ),
      rawNotes && rawNotes.length > 0
        ? sideEffects?.materializeNotes
          ? sideEffects.materializeNotes(
              userId,
              projectId,
              existingItem.id,
              rawNotes,
              existingRec,
            )
          : materializeDeduplicatedNotes({
              catalogFacade,
              userId,
              projectId,
              itemId: existingItem.id,
              notes: rawNotes,
              createdItem: existingRec,
              logger,
            })
        : undefined,
      ...uniqueCollectionIds.map((colId) =>
        catalogFacade!.assignItemsToCollection!(
          userId,
          colId,
          [existingItem.id],
          projectId,
        ),
      ),
    ]);
  } catch (sideEffectErr: unknown) {
    logger?.warn(
      `Side-effects failed for matched item ${existingItem.id}: ${sideEffectErr instanceof Error ? sideEffectErr.message : String(sideEffectErr)}`,
    );
  }

  return { item: { ...resultItem, wasPreExistingMatch: true }, patchedFields };
}

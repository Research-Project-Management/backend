import {
  isRejectedCitedIdentifier,
  ItemProvenancePolicy,
} from '@/modules/library/core';
import {
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';

const EFFECTIVE_FIELD_COUPLED_FALLBACKS: Readonly<
  Record<string, readonly string[]>
> = {
  abstract: ['abstractNote'],
  abstractNote: ['abstract'],
  publicationTitle: [
    'journal',
    'proceedingsTitle',
    'bookTitle',
    'repository',
    'venue',
  ],
  journal: ['publicationTitle'],
  proceedingsTitle: ['publicationTitle'],
  bookTitle: ['publicationTitle'],
  repository: ['publicationTitle'],
  year: ['date', 'publicationDate'],
  date: ['publicationDate', 'year'],
  publicationDate: ['date', 'year'],
};

function isNonEmptyFieldValue(val: unknown): boolean {
  return val !== undefined && val !== null && val !== '';
}

export function asMetaObject(val: unknown): Record<string, unknown> {
  return isRecord(val) ? val : {};
}

export interface EffectiveFieldLookupOptions {
  excludeGenericsFromSpecificTarget?: boolean;
}

export function getEffectiveItemField(
  item: unknown,
  field: string,
  metaOverride?: Record<string, unknown>,
  options?: EffectiveFieldLookupOptions,
): unknown {
  const rec = asMetaObject(item);
  const meta = metaOverride || asMetaObject(rec.metadata);
  const lowerField = field.trim().toLowerCase();
  const isIdentifierLookup =
    lowerField === 'doi' ||
    lowerField === 'isbn' ||
    lowerField === 'issn' ||
    lowerField === 'pmid' ||
    lowerField === 'pmcid' ||
    lowerField === 'arxivid' ||
    lowerField === 'arxiv';
  const rejectedCitedDoi = meta.rejectedCitedDoi ?? rec.rejectedCitedDoi;
  const isBlockedIdentifier = (val: unknown): boolean =>
    isIdentifierLookup &&
    Boolean(rejectedCitedDoi) &&
    isRejectedCitedIdentifier(val, rejectedCitedDoi) &&
    !ItemProvenancePolicy.inspectFieldUserLock(meta, field).locked;

  const topVal = rec[field];
  if (isNonEmptyFieldValue(topVal) && !isBlockedIdentifier(topVal)) {
    return topVal;
  }
  const metaVal = meta[field];
  if (isNonEmptyFieldValue(metaVal) && !isBlockedIdentifier(metaVal)) {
    return metaVal;
  }

  const excludeGenerics = options?.excludeGenericsFromSpecificTarget === true;
  const coupledAliases = Array.from(
    new Set([
      ...ItemProvenancePolicy.getCoupledFieldAliases(field),
      ...(EFFECTIVE_FIELD_COUPLED_FALLBACKS[field] ?? []),
    ]),
  ).filter((alias) => {
    if (excludeGenerics) {
      if (
        (field === 'date' || field === 'publicationDate') &&
        alias === 'year'
      ) {
        return false;
      }
      if (
        (field === 'bookTitle' ||
          field === 'proceedingsTitle' ||
          field === 'repository') &&
        alias === 'publicationTitle'
      ) {
        return false;
      }
    }
    return true;
  });

  for (const alias of coupledAliases) {
    const aliasTop = rec[alias];
    if (isNonEmptyFieldValue(aliasTop) && !isBlockedIdentifier(aliasTop)) {
      return aliasTop;
    }
    const aliasMeta = meta[alias];
    if (isNonEmptyFieldValue(aliasMeta) && !isBlockedIdentifier(aliasMeta)) {
      return aliasMeta;
    }
  }

  if (isIdentifierLookup && Array.isArray(rec.identifiers)) {
    const targetIdType = lowerField === 'arxivid' ? 'arxiv' : lowerField;
    for (const ident of rec.identifiers) {
      if (!isRecord(ident)) continue;
      const rawType = toSafeString(ident.type ?? ident.identifierType)
        .trim()
        .toLowerCase();
      const normType = rawType === 'arxivid' ? 'arxiv' : rawType;
      if (
        normType === targetIdType &&
        isNonEmptyFieldValue(ident.value) &&
        !isBlockedIdentifier(ident.value)
      ) {
        return ident.value;
      }
    }
  }

  return undefined;
}

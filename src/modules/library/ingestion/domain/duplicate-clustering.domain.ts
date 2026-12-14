import {
  DuplicateCandidateItem,
  normalizeDoi,
  normalizeArxivId,
  normalizePmid,
  normalizeIsbn,
  PREPRINT_SERVER_VENUE_REGEX,
  ItemsMapper,
} from '@/modules/library/core';
import {
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';
import {
  DuplicateClusterResult,
  DuplicateClusterItem,
} from '@/modules/library/ingestion/types/ingestion.types';
import {
  normalizeTitleForDedupe,
  extractContributorAuthors,
  generateDedupeBucketKey,
  calculateTitleSimilarity,
  hasConflictingPartOrSupplementMarkers,
} from './deduplication.domain';

import {
  asMetaObject,
  getEffectiveItemField,
  type EffectiveFieldLookupOptions,
} from './duplicate-effective-field.domain';

export {
  PREPRINT_SERVER_VENUE_REGEX,
  asMetaObject,
  getEffectiveItemField,
  type EffectiveFieldLookupOptions,
};

export interface RawDuplicateCluster {
  clusterId: string;
  matchReason: DuplicateClusterResult['matchReason'];
  confidence: number;
  recommendedMasterId: string;
  rawGroup: DuplicateCandidateItem[];
}

/**
 * Guarded Disjoint-Set Union (Union-Find with Path Compression) for Equivalence Clustering.
 */
class DisjointSet<T> {
  private readonly parent: Int32Array;
  private readonly members: number[][];

  constructor(private readonly items: readonly T[]) {
    const n = items.length;
    this.parent = new Int32Array(n);
    this.members = Array.from({ length: n }, (_, i) => {
      this.parent[i] = i;
      return [i];
    });
  }

  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root];
    let curr = i;
    while (curr !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  tryUnion(
    i: number,
    j: number,
    isCompatible: (a: T, b: T) => boolean,
  ): boolean {
    const rootI = this.find(i);
    const rootJ = this.find(j);
    if (rootI === rootJ) return true;
    for (const idxA of this.members[rootI]) {
      for (const idxB of this.members[rootJ]) {
        if (!isCompatible(this.items[idxA], this.items[idxB])) return false;
      }
    }
    const [keep, merge] = rootI < rootJ ? [rootI, rootJ] : [rootJ, rootI];
    this.parent[merge] = keep;
    this.members[keep].push(...this.members[merge]);
    this.members[merge] = [];
    return true;
  }

  extractClusters(): T[][] {
    const clusters: T[][] = [];
    for (let i = 0; i < this.items.length; i++) {
      if (this.parent[i] === i && this.members[i].length > 1) {
        clusters.push(this.members[i].map((idx) => this.items[idx]));
      }
    }
    return clusters;
  }
}

export function isPreprintDoiValue(doi?: string | null): boolean {
  if (!doi) return false;
  const norm = (normalizeDoi(doi) || doi).toLowerCase().trim();
  return (
    norm.startsWith('10.48550/arxiv.') ||
    norm.startsWith('10.1101/') ||
    norm.startsWith('10.21203/') ||
    norm.startsWith('10.26434/') ||
    norm.startsWith('10.2139/ssrn.') ||
    norm.startsWith('10.5281/zenodo.') ||
    norm.startsWith('10.31219/osf.io/') ||
    norm.startsWith('10.36227/techrxiv.') ||
    norm.startsWith('10.13140/rg.') ||
    norm.includes('/arxiv.')
  );
}

export function isPreprintCandidateItem(item: DuplicateCandidateItem): boolean {
  const rec = asMetaObject(item);
  const meta = isRecord(item.metadata) ? item.metadata : {};
  const itemType = toSafeString(item.itemType || meta.itemType).trim();
  if (itemType === 'preprint') return true;
  const metaDoi = typeof meta.doi === 'string' ? meta.doi : undefined;
  if (isPreprintDoiValue(item.doi || metaDoi)) {
    return true;
  }
  const rawArxiv =
    rec.arxivId ?? meta.arxivId ?? meta.archiveID ?? meta.archiveId;
  if (typeof rawArxiv === 'string' && rawArxiv.trim().length > 0) {
    return true;
  }
  for (const k of ['publicationTitle', 'journal', 'repository', 'venue']) {
    const val = toSafeString(rec[k] ?? meta[k]).trim();
    if (
      val &&
      (PREPRINT_SERVER_VENUE_REGEX.test(val) || /^arxiv\s*:/i.test(val))
    ) {
      return true;
    }
  }
  return false;
}

const WORD_ORDINAL_TO_NUMBER: Readonly<Record<string, string>> = {
  first: '1',
  second: '2',
  third: '3',
  fourth: '4',
  fifth: '5',
  sixth: '6',
  seventh: '7',
  eighth: '8',
  ninth: '9',
  tenth: '10',
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
};

export function normalizeNumericLocatorToken(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const digitMatch = trimmed.match(/\b(\d+)(?:st|nd|rd|th)?\b/);
  if (digitMatch && digitMatch[1]) {
    return String(parseInt(digitMatch[1], 10));
  }
  const cleanedWords = trimmed
    .replace(/\b(?:vol(?:ume)?|ed(?:ition)?|rev(?:ised)?)\.?\b/g, ' ')
    .trim();
  for (const token of cleanedWords.split(/[^a-z0-9]+/)) {
    if (token && WORD_ORDINAL_TO_NUMBER[token]) {
      return WORD_ORDINAL_TO_NUMBER[token];
    }
  }
  return trimmed.replace(/[^a-z0-9]/g, '');
}

export function normalizeIssueToken(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^(?:no\.?|issue|iss\.?|number|num\.?|#)\s*/i, '')
    .trim()
    .toLowerCase();
  if (!trimmed) return '';
  return trimmed.replace(/\b0+(\d+)\b/g, '$1');
}

export function isLocalOrElectronicPageRange(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(?:e\d+|art(?:icle)?[\s.:#-]*\d+|\d{5,})\b/i.test(trimmed)) {
    return true;
  }
  if (/^1(?:\s*[-\u2010-\u2015\u2212]\s*\d+|\s*pp?\.?)?$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function getCandidateItemAuthors(
  item: DuplicateCandidateItem & { authors?: string[] },
): string[] {
  const fromContributors = extractContributorAuthors(item);
  return fromContributors.length > 0 ? fromContributors : item.authors || [];
}

export function mapCandidateToClusterItem(
  m: DuplicateCandidateItem,
  resolveItemType: (item: unknown) => string,
  hydratedRaw?: Record<string, unknown>,
): DuplicateClusterItem {
  const source: DuplicateCandidateItem = hydratedRaw
    ? { ...hydratedRaw, ...m, ...(isRecord(hydratedRaw) ? hydratedRaw : {}) }
    : m;
  const rawAuthors = hydratedRaw?.authors;
  const candidateAuthors = Array.isArray(rawAuthors)
    ? rawAuthors.filter((a): a is string => typeof a === 'string')
    : undefined;
  const domainProjected: Record<string, unknown> =
    hydratedRaw &&
    Array.isArray(hydratedRaw.creators) &&
    Array.isArray(hydratedRaw.tags) &&
    typeof hydratedRaw.createdAt === 'string'
      ? hydratedRaw
      : ItemsMapper.toDomain({
          ...source,
          itemType: resolveItemType(source),
          authors: getCandidateItemAuthors({
            ...m,
            ...(candidateAuthors ? { authors: candidateAuthors } : {}),
          }),
        });

  const projTitle =
    typeof domainProjected.title === 'string' ? domainProjected.title : '';
  const projItemType =
    typeof domainProjected.itemType === 'string'
      ? domainProjected.itemType
      : '';
  const projDoi =
    typeof domainProjected.doi === 'string' ? domainProjected.doi : undefined;
  const projYear =
    typeof domainProjected.year === 'number'
      ? domainProjected.year
      : typeof domainProjected.year === 'string' && domainProjected.year.trim()
        ? Number(domainProjected.year)
        : undefined;
  const projAuthors = Array.isArray(domainProjected.authors)
    ? domainProjected.authors.filter((a): a is string => typeof a === 'string')
    : [];
  const projCitationKey =
    typeof domainProjected.citationKey === 'string'
      ? domainProjected.citationKey
      : undefined;

  return {
    ...domainProjected,
    id: m.id,
    title: projTitle || m.title,
    itemType: projItemType || resolveItemType(m) || 'journalArticle',
    doi: (projDoi || m.doi) ?? undefined,
    year:
      (typeof projYear === 'number' && Number.isFinite(projYear)
        ? projYear
        : m.year) ?? undefined,
    authors: projAuthors.length > 0 ? projAuthors : getCandidateItemAuthors(m),
    citationKey: (projCitationKey || m.citationKey) ?? undefined,
  };
}

export function collectExactIdentifierClusters(params: {
  items: DuplicateCandidateItem[];
  groupedItemIds: Set<string>;
  rawClusters: RawDuplicateCluster[];
  getEffectiveItemField: (item: unknown, field: string) => unknown;
  areCompatibleIdentifierDuplicates: (
    itemA: DuplicateCandidateItem,
    itemB: DuplicateCandidateItem,
    matchedIdentifierType: string,
  ) => boolean;
  computeRecommendedMasterId: (items: DuplicateCandidateItem[]) => string;
  isDismissedPair?: (
    itemA: DuplicateCandidateItem,
    itemB: DuplicateCandidateItem,
  ) => boolean;
}): void {
  const {
    items,
    groupedItemIds,
    rawClusters,
    getEffectiveItemField: lookupEffectiveField,
    areCompatibleIdentifierDuplicates,
    computeRecommendedMasterId,
    isDismissedPair,
  } = params;

  const clusterByIdentifier = (
    idType: string,
    getIdFn: (it: DuplicateCandidateItem) => string | null | undefined,
    matchReason: 'EXACT_DOI' | 'EXACT_ARXIV' | 'EXACT_PMID' | 'EXACT_ISBN',
  ) => {
    // Absorb ungrouped items matching an existing Tier 0/Tier 1 cluster's exact identifier in O(C + N)
    const clustersByIdent = new Map<string, RawDuplicateCluster[]>();
    for (const rc of rawClusters) {
      const seen = new Set<string>();
      for (const member of rc.rawGroup) {
        const cleanMemberId = (getIdFn(member) || '').toLowerCase().trim();
        if (!cleanMemberId || seen.has(cleanMemberId)) continue;
        seen.add(cleanMemberId);
        const list = clustersByIdent.get(cleanMemberId);
        if (list) list.push(rc);
        else clustersByIdent.set(cleanMemberId, [rc]);
      }
    }

    if (clustersByIdent.size > 0) {
      const modified = new Set<RawDuplicateCluster>();
      for (const item of items) {
        if (groupedItemIds.has(item.id)) continue;
        const cleanItemId = (getIdFn(item) || '').toLowerCase().trim();
        const candidateClusters = cleanItemId
          ? clustersByIdent.get(cleanItemId)
          : undefined;
        if (!candidateClusters) continue;
        for (const rc of candidateClusters) {
          const isCompatible = rc.rawGroup.every(
            (existing) =>
              (!isDismissedPair || !isDismissedPair(item, existing)) &&
              areCompatibleIdentifierDuplicates(item, existing, idType),
          );
          if (isCompatible) {
            rc.rawGroup.push(item);
            groupedItemIds.add(item.id);
            modified.add(rc);
            break;
          }
        }
      }
      for (const rc of modified)
        rc.recommendedMasterId = computeRecommendedMasterId(rc.rawGroup);
    }

    const map = new Map<string, DuplicateCandidateItem[]>();
    for (const item of items) {
      if (groupedItemIds.has(item.id)) continue;
      const clean = (getIdFn(item) || '').toLowerCase().trim();
      if (!clean) continue;
      const existing = map.get(clean) || [];
      existing.push(item);
      map.set(clean, existing);
    }

    map.forEach((matchedItems, idVal) => {
      const available = matchedItems.filter((it) => !groupedItemIds.has(it.id));
      if (available.length <= 1) return;

      const dsu = new DisjointSet(available);
      for (let i = 0; i < available.length; i++) {
        for (let j = i + 1; j < available.length; j++) {
          dsu.tryUnion(
            i,
            j,
            (a, b) =>
              (!isDismissedPair || !isDismissedPair(a, b)) &&
              areCompatibleIdentifierDuplicates(a, b, idType),
          );
        }
      }

      for (const compatibleGroup of dsu.extractClusters()) {
        compatibleGroup.forEach((m) => groupedItemIds.add(m.id));
        rawClusters.push({
          clusterId: `${idType}-${idVal.replace(/[^a-z0-9]/g, '-').substring(0, 32)}`,
          matchReason,
          confidence: 1.0,
          recommendedMasterId: computeRecommendedMasterId(compatibleGroup),
          rawGroup: compatibleGroup,
        });
      }
    });
  };

  const idSpecs: Array<
    [
      'doi' | 'arxivId' | 'pmid' | 'isbn',
      (val?: string | null) => string | undefined,
      'EXACT_DOI' | 'EXACT_ARXIV' | 'EXACT_PMID' | 'EXACT_ISBN',
    ]
  > = [
    ['doi', normalizeDoi, 'EXACT_DOI'],
    [
      'arxivId',
      (val) => normalizeArxivId(val, { stripVersion: true }),
      'EXACT_ARXIV',
    ],
    ['pmid', normalizePmid, 'EXACT_PMID'],
    ['isbn', normalizeIsbn, 'EXACT_ISBN'],
  ];
  for (const [field, normFn, reason] of idSpecs) {
    clusterByIdentifier(
      field,
      (it) => {
        const rawVal = lookupEffectiveField(it, field);
        return normFn(typeof rawVal === 'string' ? rawVal : undefined);
      },
      reason,
    );
  }
}

export function collectFuzzyTitleYearAuthorClusters(params: {
  items: DuplicateCandidateItem[];
  groupedItemIds: Set<string>;
  rawClusters: RawDuplicateCluster[];
  isDismissedPair: (
    itemA: DuplicateCandidateItem,
    itemB: DuplicateCandidateItem,
  ) => boolean;
  hasConflictingTier2BibliographicEvidence: (
    itemA: DuplicateCandidateItem,
    itemB: DuplicateCandidateItem,
  ) => boolean;
  computeRecommendedMasterId: (items: DuplicateCandidateItem[]) => string;
}): void {
  const {
    items,
    groupedItemIds,
    rawClusters,
    isDismissedPair,
    hasConflictingTier2BibliographicEvidence,
    computeRecommendedMasterId,
  } = params;

  const fuzzyBuckets = new Map<string, DuplicateCandidateItem[]>();
  for (const item of items) {
    if (groupedItemIds.has(item.id)) continue;
    if (normalizeTitleForDedupe(item.title).length < 5) continue;
    const bucketKey = generateDedupeBucketKey(
      item.title,
      getCandidateItemAuthors(item),
    );
    const bucket = fuzzyBuckets.get(bucketKey) || [];
    bucket.push(item);
    fuzzyBuckets.set(bucketKey, bucket);
  }

  fuzzyBuckets.forEach((bucket, key) => {
    const available = bucket.filter((it) => !groupedItemIds.has(it.id));
    if (available.length <= 1) return;

    const isFuzzyCompatible = (
      member: DuplicateCandidateItem,
      itemB: DuplicateCandidateItem,
    ): boolean => {
      if (isDismissedPair(member, itemB)) return false;
      if (hasConflictingTier2BibliographicEvidence(member, itemB)) {
        return false;
      }
      if (
        hasConflictingPartOrSupplementMarkers(
          member.title || '',
          itemB.title || '',
        )
      ) {
        return false;
      }
      const isPreprintEvolution =
        isPreprintCandidateItem(member) || isPreprintCandidateItem(itemB);
      const maxYearGap = isPreprintEvolution ? 3 : 1;
      const yearMatch =
        member.year == null ||
        itemB.year == null ||
        Math.abs(member.year - itemB.year) <= maxYearGap;
      if (!yearMatch) return false;
      return calculateTitleSimilarity(member.title, itemB.title) >= 0.88;
    };

    const dsu = new DisjointSet(available);
    for (let i = 0; i < available.length; i++) {
      for (let j = i + 1; j < available.length; j++) {
        dsu.tryUnion(i, j, isFuzzyCompatible);
      }
    }

    for (const group of dsu.extractClusters()) {
      group.forEach((g) => groupedItemIds.add(g.id));
      rawClusters.push({
        clusterId: `fuzzy-${key.replace(/[^a-z0-9]/g, '-').substring(0, 24)}-${group[0].id.substring(0, 8)}`,
        matchReason: 'FUZZY_TITLE_YEAR_AUTHOR',
        confidence: 0.85,
        recommendedMasterId: computeRecommendedMasterId(group),
        rawGroup: group,
      });
    }
  });
}

/**
 * Pure Domain Policy: Provider Authority Tiers, Weights & Priorities
 *
 * Single source of truth for reconciling metadata provenance across
 * MetadataService (`PROVIDER_PRIORITY`) and MetadataCoalescePolicy (`SOURCE_WEIGHTS`).
 */

export enum OriginTier {
  FILENAME_FALLBACK = 0,
  LOCAL_EXTRACTED = 1,
  SUPPLEMENTAL_GRAPH = 2,
  AUTHORITATIVE_REGISTRY = 3,
  USER_OVERRIDE = 4,
}

const USER_OVERRIDE_PROVIDERS = new Set([
  'useroverride',
  'user',
  'manual',
  'useridentifier',
]);
const AUTHORITATIVE_REGISTRY_PROVIDERS = new Set([
  'crossref',
  'pubmed',
  'arxiv',
  'openlibrary',
  'zoteroconnector',
  'zotero',
  'bibliographyrecord',
  'enrichedprovider',
  'metadataresolution',
  'directidentifier',
]);
const SUPPLEMENTAL_GRAPH_PROVIDERS = new Set([
  'openalex',
  'semanticscholar',
  'dblp',
  'europepmc',
  'datacite',
  'unpaywall',
  'bibtex',
  'ris',
  'csljson',
  'csl_json',
]);
const LOCAL_EXTRACTED_PROVIDERS = new Set([
  'trustedpaper',
  'stagedpdf',
  'pdfmetadata',
  'localpdfextraction',
  'localinprocess',
  'local_in_process',
  'localpdf',
  'local_pdf',
  'urlscraper',
  'urlcapture',
  'file',
]);

export const TIER_BASE_WEIGHT: Readonly<Record<OriginTier, number>> = {
  [OriginTier.USER_OVERRIDE]: 10.0,
  [OriginTier.AUTHORITATIVE_REGISTRY]: 1.0,
  [OriginTier.SUPPLEMENTAL_GRAPH]: 0.85,
  [OriginTier.LOCAL_EXTRACTED]: 0.6,
  [OriginTier.FILENAME_FALLBACK]: 0.45,
};

export const AUTHORITY_SOURCE_WEIGHTS: Readonly<Record<string, number>> = {
  useroverride: 10.0,
  user: 10.0,
  manual: 10.0,
  useridentifier: 10.0,
  crossref: 1.0,
  pubmed: 1.0,
  zoteroconnector: 1.0,
  zotero: 1.0,
  bibliographyrecord: 1.0,
  enrichedprovider: 1.0,
  metadataresolution: 1.0,
  directidentifier: 1.0,
  arxiv: 1.0,
  openlibrary: 1.0,
  openalex: 0.85,
  semanticscholar: 0.85,
  dblp: 0.85,
  europepmc: 0.85,
  datacite: 0.85,
  unpaywall: 0.85,
  bibtex: 0.85,
  ris: 0.85,
  csljson: 0.85,
  trustedpaper: 0.6,
  stagedpdf: 0.6,
  pdfmetadata: 0.6,
  localpdfextraction: 0.6,
  localinprocess: 0.6,
  localpdf: 0.6,
  urlscraper: 0.6,
  urlcapture: 0.6,
  file: 0.6,
  filenamefallback: 0.45,
  filename: 0.45,
};

export const AUTHORITY_PROVIDER_PRIORITY: Readonly<Record<string, number>> = {
  useroverride: 1000,
  user: 1000,
  manual: 1000,
  useridentifier: 1000,
  crossref: 95,
  pubmed: 92,
  zoteroconnector: 90,
  zotero: 90,
  bibliographyrecord: 90,
  enrichedprovider: 90,
  metadataresolution: 90,
  directidentifier: 90,
  arxiv: 88,
  openlibrary: 86,
  openalex: 85,
  semanticscholar: 82,
  dblp: 80,
  europepmc: 78,
  datacite: 75,
  bibtex: 74,
  ris: 74,
  csljson: 74,
  unpaywall: 70,
  trustedpaper: 60,
  stagedpdf: 60,
  pdfmetadata: 60,
  localpdfextraction: 60,
  localinprocess: 60,
  localpdf: 60,
  urlscraper: 58,
  urlcapture: 58,
  file: 55,
  filenamefallback: 45,
  filename: 45,
};

export function resolveProviderTier(
  provider: string | undefined,
  _field?: string,
): OriginTier {
  if (!provider || !provider.trim()) return OriginTier.FILENAME_FALLBACK;
  const lower = provider
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (USER_OVERRIDE_PROVIDERS.has(lower)) return OriginTier.USER_OVERRIDE;
  if (AUTHORITATIVE_REGISTRY_PROVIDERS.has(lower))
    return OriginTier.AUTHORITATIVE_REGISTRY;
  if (SUPPLEMENTAL_GRAPH_PROVIDERS.has(lower))
    return OriginTier.SUPPLEMENTAL_GRAPH;
  if (LOCAL_EXTRACTED_PROVIDERS.has(lower)) return OriginTier.LOCAL_EXTRACTED;
  return OriginTier.FILENAME_FALLBACK;
}

export function getAuthoritySourceWeight(
  provider: string | undefined,
  field?: string,
): number {
  if (!provider || !provider.trim()) {
    return TIER_BASE_WEIGHT[OriginTier.FILENAME_FALLBACK];
  }
  const lower = provider
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, ''),
    fieldLower = (field ?? '').trim().toLowerCase();
  const tier = resolveProviderTier(lower, fieldLower);
  if (tier === OriginTier.USER_OVERRIDE)
    return TIER_BASE_WEIGHT[OriginTier.USER_OVERRIDE];
  if (fieldLower === 'doi' && lower === 'crossref') return 1.05;
  if ((fieldLower === 'pmid' || fieldLower === 'pmcid') && lower === 'pubmed')
    return 1.05;
  if (
    (fieldLower === 'arxivid' || fieldLower === 'archiveid') &&
    lower === 'arxiv'
  )
    return 1.05;
  if (
    (fieldLower === 'tags' ||
      fieldLower === 'keywords' ||
      fieldLower === 'labels') &&
    lower === 'crossref'
  )
    return 0.35;
  return AUTHORITY_SOURCE_WEIGHTS[lower] ?? TIER_BASE_WEIGHT[tier];
}

export const resolveProviderFieldWeight = getAuthoritySourceWeight;

export function getAuthorityProviderPriority(
  provider: string | undefined,
  field?: string,
): number {
  if (!provider || !provider.trim()) {
    return Math.round(TIER_BASE_WEIGHT[OriginTier.FILENAME_FALLBACK] * 100);
  }
  const lower = provider
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, ''),
    fieldLower = (field ?? '').trim().toLowerCase();
  if (USER_OVERRIDE_PROVIDERS.has(lower)) return 1000;
  if (
    (fieldLower === 'tags' ||
      fieldLower === 'keywords' ||
      fieldLower === 'labels') &&
    lower === 'crossref'
  )
    return 35;
  return (
    AUTHORITY_PROVIDER_PRIORITY[lower] ??
    Math.round(getAuthoritySourceWeight(provider, field) * 100)
  );
}

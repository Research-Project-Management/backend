import { Injectable, Optional } from '@nestjs/common';
import {
  MetadataRequest,
  ProviderCapability,
  ProviderName,
  ProviderResult,
} from '@/modules/library/ingestion/types/metadata.types';
import {
  cleanBibliographicText,
  cleanAbstractText,
  normalizeDoi,
  normalizeArxivId,
  normalizePmid,
  normalizePmcid,
  normalizePageRange,
  parseCreatorString,
  HttpClient,
  LibraryConfigService,
  libraryConfig,
  getUserAgent,
} from '@/modules/library/core';
import {
  getStringField,
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';
import { BaseMetadataProvider } from './base-metadata.provider';

/**
 * Semantic Scholar Graph API Provider.
 *
 * Provides access to 200M+ academic papers with AI-generated TLDR summaries,
 * citation metrics (including influential citations), and title semantic search fallback.
 * Operates with 0đ cost on the public open access tier.
 */
@Injectable()
export class SemanticScholarProvider extends BaseMetadataProvider {
  readonly id: ProviderName = 'SemanticScholar';
  readonly capabilities: ProviderCapability = {
    queryTypes: ['DOI', 'ARXIV', 'PMID', 'TITLE'],
    isAuthoritative: false,
    timeoutMs: 6000,
    maxConcurrency: 3,
  };

  private readonly FIELDS =
    'title,authors,year,publicationDate,venue,publicationVenue,journal,publicationTypes,abstract,openAccessPdf,citationCount,referenceCount,influentialCitationCount,tldr,externalIds,url';

  constructor(
    httpClient?: HttpClient,
    @Optional() private readonly configService?: LibraryConfigService,
  ) {
    super(httpClient);
  }

  private get baseUrl(): string {
    const base =
      this.configService?.providers.semanticScholarBaseUrl ??
      libraryConfig().providers.semanticScholarBaseUrl;
    return base.endsWith('/paper') ? base : `${base}/paper`;
  }

  async resolve(
    request: MetadataRequest,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const rawQuery = request.query?.trim();
    if (!rawQuery) return null;

    let targetUrl: string;
    let identifier = rawQuery;
    let isSpecificId = false;

    const arxiv = normalizeArxivId(rawQuery, { stripVersion: true });
    const doi = normalizeDoi(rawQuery);
    const pmid = normalizePmid(rawQuery);

    if (arxiv) {
      targetUrl = `${this.baseUrl}/ARXIV:${encodeURIComponent(arxiv)}?fields=${this.FIELDS}`;
      identifier = arxiv;
      isSpecificId = true;
    } else if (doi) {
      targetUrl = `${this.baseUrl}/DOI:${encodeURIComponent(doi)}?fields=${this.FIELDS}`;
      identifier = doi;
      isSpecificId = true;
    } else if (pmid) {
      targetUrl = `${this.baseUrl}/PMID:${encodeURIComponent(pmid)}?fields=${this.FIELDS}`;
      identifier = pmid;
      isSpecificId = true;
    } else {
      targetUrl = `${this.baseUrl}/search?query=${encodeURIComponent(rawQuery)}&limit=5&fields=${this.FIELDS}`;
    }

    const headers = {
      'User-Agent': getUserAgent('SemanticScholar'),
      Accept: 'application/json',
    };

    const payload = await this.fetchJsonWithResilience(
      targetUrl,
      signal,
      headers,
      {
        contextLabel: `query: ${identifier}`,
        swallowNetworkError: true,
      },
    );
    if (!payload) return null;

    let paper: Record<string, unknown> | null = null;
    if (isSpecificId) {
      paper = payload;
    } else {
      const candidates = Array.isArray(payload?.data)
        ? payload.data.filter(isRecord)
        : [];
      const { bestMatch } = this.rankBestTitleCandidate(
        candidates,
        rawQuery,
        (item) => (typeof item.title === 'string' ? item.title : ''),
        undefined,
        {
          authorHint: request.authorHint,
          yearHint: request.yearHint,
          getAuthors: (item) => item.authors,
          getYear: (item) =>
            typeof item.year === 'number' || typeof item.year === 'string'
              ? item.year
              : undefined,
        },
      );
      paper = bestMatch;
    }
    if (!paper || !paper.title) return null;

    return this.mapPaperToProviderResult(paper, identifier, isSpecificId);
  }

  private mapPaperToProviderResult(
    paper: Record<string, unknown>,
    identifier: string,
    isSpecificId: boolean,
  ): ProviderResult {
    const cleanTitle = cleanBibliographicText(
      typeof paper.title === 'string' ? paper.title : '',
    );
    const authorsList = Array.isArray(paper.authors) ? paper.authors : [];
    const authors: string[] = authorsList
      .map((a) => (typeof a === 'string' ? a : getStringField(a, 'name')))
      .filter((name: string | undefined): name is string =>
        Boolean(name && typeof name === 'string'),
      );

    const creators = authors.map((a, idx) =>
      parseCreatorString(a, idx, 'author'),
    );

    const publicationDate =
      typeof paper.publicationDate === 'string' && paper.publicationDate.trim()
        ? paper.publicationDate.trim()
        : undefined;

    let year: number | undefined;
    if (typeof paper.year === 'number' || typeof paper.year === 'string') {
      const parsedYear = parseInt(String(paper.year), 10);
      if (!isNaN(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100) {
        year = parsedYear;
      }
    } else if (publicationDate) {
      const m = publicationDate.match(/^(\d{4})/);
      if (m) year = parseInt(m[1], 10);
    }

    const pubVenue = isRecord(paper.publicationVenue)
      ? paper.publicationVenue
      : undefined;
    const pubVenueIssn = getStringField(pubVenue, 'issn');
    const issn = pubVenueIssn?.trim() ? pubVenueIssn.trim() : undefined;
    const journalObj = isRecord(paper.journal) ? paper.journal : undefined;
    const pubVenueName = getStringField(pubVenue, 'name');
    const rawVenue =
      typeof paper.venue === 'string' && paper.venue.trim()
        ? paper.venue.trim()
        : pubVenueName?.trim() || undefined;
    const journalName = getStringField(journalObj, 'name');
    const venue =
      (journalName && journalName.trim() ? journalName.trim() : undefined) ||
      rawVenue;
    const journalVolume = getStringField(journalObj, 'volume');
    const volume = journalVolume?.trim() ? journalVolume.trim() : undefined;
    const journalPages = getStringField(journalObj, 'pages');
    const pages = journalPages?.trim()
      ? normalizePageRange(journalPages.trim())
      : undefined;

    const abstract =
      typeof paper.abstract === 'string'
        ? cleanAbstractText(paper.abstract)
        : undefined;
    const externalIds = isRecord(paper.externalIds)
      ? paper.externalIds
      : undefined;
    const extDoi = externalIds?.DOI ? toSafeString(externalIds.DOI) : '';
    const doi = extDoi ? normalizeDoi(extDoi) : undefined;
    const extArxiv = externalIds?.ArXiv ? toSafeString(externalIds.ArXiv) : '';
    const arxivId = extArxiv ? normalizeArxivId(extArxiv) : undefined;
    const extPmid = externalIds?.PubMed ? toSafeString(externalIds.PubMed) : '';
    const pmid = extPmid ? normalizePmid(extPmid) : undefined;
    const extPmcid = externalIds?.PubMedCentral
      ? toSafeString(externalIds.PubMedCentral)
      : '';
    const pmcid = extPmcid ? normalizePmcid(extPmcid) : undefined;

    const pubTypes = (
      Array.isArray(paper.publicationTypes) ? paper.publicationTypes : []
    ).map((t) => toSafeString(t).toLowerCase());
    const venueType = (getStringField(pubVenue, 'type') || '').toLowerCase();

    let itemType = 'journalArticle';
    if (pubTypes.includes('booksection')) {
      itemType = 'bookSection';
    } else if (pubTypes.includes('book')) {
      itemType = 'book';
    } else if (pubTypes.includes('conference') || venueType === 'conference') {
      itemType = 'conferencePaper';
    } else if (
      arxivId &&
      (!venue || /^arxiv\b/i.test(venue)) &&
      (!doi || doi.toLowerCase().startsWith('10.48550/arxiv.'))
    ) {
      itemType = 'preprint';
    }

    const proceedingsTitle = itemType === 'conferencePaper' ? venue : undefined;
    const conferenceName =
      itemType === 'conferencePaper'
        ? pubVenueName?.trim() || venue
        : undefined;
    const repository = itemType === 'preprint' && arxivId ? 'arXiv' : undefined;
    const archive = arxivId ? 'arXiv' : undefined;
    const archiveId = arxivId ? `arXiv:${arxivId}` : undefined;

    const citationCount =
      typeof paper.citationCount === 'number' && paper.citationCount >= 0
        ? paper.citationCount
        : undefined;
    const referenceCount =
      typeof paper.referenceCount === 'number' && paper.referenceCount >= 0
        ? paper.referenceCount
        : undefined;

    const openAccessUrl =
      getStringField(paper.openAccessPdf, 'url') || undefined;
    const canonicalUrl =
      openAccessUrl ||
      (typeof paper.url === 'string' && paper.url.trim()
        ? paper.url.trim()
        : undefined) ||
      (doi ? `https://doi.org/${doi}` : undefined);

    return this.buildProviderResult({
      identifier,
      confidenceScore: isSpecificId ? 0.92 : 0.85,
      rawPayload: { title: cleanTitle, venue, year, doi, arxivId },
      retrievalMethod: 'api',
      sourceUrl: canonicalUrl,
      canonicalId: doi
        ? `doi:${doi}`
        : arxivId
          ? `arxiv:${arxivId}`
          : `s2:${identifier}`,
      isOpenAccess: Boolean(openAccessUrl),
      openAccessPdfUrl: openAccessUrl,
      metadata: {
        itemType,
        title: cleanTitle,
        creators,
        authors,
        year,
        ...(publicationDate ? { publicationDate, date: publicationDate } : {}),
        doi,
        arxivId,
        pmid,
        ...(pmcid ? { pmcid } : {}),
        ...(issn ? { issn } : {}),
        journal: itemType === 'preprint' ? undefined : venue,
        publicationTitle: itemType === 'preprint' ? undefined : venue,
        ...(proceedingsTitle ? { proceedingsTitle } : {}),
        ...(conferenceName ? { conferenceName } : {}),
        ...(volume ? { volume } : {}),
        ...(pages ? { pages } : {}),
        ...(repository ? { repository } : {}),
        ...(archive ? { archive } : {}),
        ...(archiveId ? { archiveId } : {}),
        ...(citationCount !== undefined ? { citationCount } : {}),
        ...(referenceCount !== undefined ? { referenceCount } : {}),
        ...(openAccessUrl ? { openAccessPdfUrl: openAccessUrl } : {}),
        abstract,
        url: canonicalUrl,
        libraryCatalog: 'Semantic Scholar',
      },
    });
  }
}

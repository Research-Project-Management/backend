import { Injectable, Optional } from '@nestjs/common';
import {
  MetadataRequest,
  ProviderCapability,
  ProviderName,
  ProviderResult,
  ProviderFetchError,
} from '@/modules/library/ingestion/types/metadata.types';
import {
  normalizeDoi,
  normalizeArxivId,
  normalizePmid,
  normalizePmcid,
  normalizeIsbn,
  cleanAbstractText,
  cleanBibliographicText,
  TITLE_MATCH_THRESHOLD,
  HttpClient,
  LibraryConfigService,
  libraryConfig,
  normalizePageRange,
  parseCreatorString,
} from '@/modules/library/core';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';
import {
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import { BaseMetadataProvider } from './base-metadata.provider';

@Injectable()
export class OpenAlexProvider extends BaseMetadataProvider {
  readonly id: ProviderName = 'OpenAlex';
  readonly capabilities: ProviderCapability = {
    queryTypes: ['DOI', 'TITLE', 'ARXIV', 'PMID'],
    isAuthoritative: false,
    timeoutMs: 8000,
    maxConcurrency: 2,
  };

  private readonly BASE_URL = 'https://api.openalex.org/works';

  constructor(
    @Optional() httpClient?: HttpClient,
    @Optional() private readonly configService?: LibraryConfigService,
  ) {
    super(httpClient);
  }

  private get mailto(): string {
    return (
      this.configService?.providers.openAlexEmail ??
      libraryConfig().providers.openAlexEmail ??
      'contact@flux.academic'
    );
  }

  private get apiKey(): string | undefined {
    return (
      this.configService?.providers.openAlexApiKey ??
      libraryConfig().providers.openAlexApiKey
    );
  }

  private async executeFetch(
    url: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers = {
      'User-Agent': `FluxResearchPlatform/1.0 (mailto:${this.mailto}; https://flux.study)`,
      Accept: 'application/json',
    };
    return this.executeHttpFetch(url, signal, headers);
  }

  async resolve(
    request: MetadataRequest,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const { query } = request;
    const cleanArxiv = normalizeArxivId(query, { stripVersion: true });
    if (cleanArxiv) {
      return this.fetchByArxiv(cleanArxiv, signal);
    }

    const cleanDoi = normalizeDoi(query);

    if (cleanDoi) {
      return this.fetchByDoi(cleanDoi, signal);
    }

    const cleanPmid = normalizePmid(query);
    if (cleanPmid) {
      return this.fetchByPmid(cleanPmid, signal);
    }

    const cleanPmcid = normalizePmcid(query);
    if (cleanPmcid) {
      return this.fetchByPmcid(cleanPmcid, signal);
    }

    if (/^https?:\/\//i.test(query.trim())) {
      return this.fetchByUrl(query.trim(), signal);
    }

    return this.searchByTitle(query, signal, request);
  }

  private appendAuthParams(url: string): string {
    const sep = url.includes('?') ? '&' : '?';
    const withMailto = `${url}${sep}mailto=${encodeURIComponent(this.mailto)}`;
    return this.apiKey
      ? `${withMailto}&api_key=${encodeURIComponent(this.apiKey)}`
      : withMailto;
  }

  private async fetchSingleItem(
    endpointPath: string,
    label: string,
    signal?: AbortSignal,
    requireTitle = false,
  ): Promise<Record<string, unknown> | null> {
    const url = this.appendAuthParams(`${this.BASE_URL}/${endpointPath}`);
    const response = await this.executeFetch(url, signal);
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ProviderFetchError(
        `OpenAlex API HTTP ${response.status} for ${label}`,
        response.status,
        this.parseRetryAfterHeader(response),
      );
    }
    let item: unknown;
    try {
      item = await response.json();
    } catch (_err) {
      throw new ProviderFetchError(
        `Failed to parse OpenAlex JSON for ${label}`,
        undefined,
        undefined,
        false,
        true,
      );
    }
    if (!isRecord(item)) return null;
    const payload = item;
    if (
      requireTitle &&
      typeof payload.title !== 'string' &&
      typeof payload.display_name !== 'string'
    ) {
      return null;
    }
    return payload;
  }

  async fetchByPmcid(
    pmcid: string,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const item = await this.fetchSingleItem(
      `pmcid:${encodeURIComponent(pmcid)}`,
      `PMCID: ${pmcid}`,
      signal,
    );
    return item ? this.transformPayload(item, `pmcid:${pmcid}`, 0.95) : null;
  }

  async fetchByUrl(
    targetUrl: string,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const url = this.appendAuthParams(
      `${this.BASE_URL}?filter=locations.landing_page_url:${encodeURIComponent(targetUrl)}`,
    );
    const response = await this.executeFetch(url, signal);
    if (response.status === 404 || !response.ok) return null;

    const parsedData: unknown = await response.json();
    const data = isRecord(parsedData) ? parsedData : null;
    const rawCandidate = Array.isArray(data?.results) ? data.results[0] : data;
    const item = isRecord(rawCandidate) ? rawCandidate : undefined;
    if (
      !item ||
      (typeof item.title !== 'string' && typeof item.display_name !== 'string')
    ) {
      return null;
    }
    const itemDoi = typeof item.doi === 'string' ? item.doi : '';
    const identifier = normalizeDoi(itemDoi) || targetUrl;
    return this.transformPayload(item, identifier, 0.9);
  }

  private async fetchByPmid(
    pmid: string,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const item = await this.fetchSingleItem(
      `pmid:${encodeURIComponent(pmid)}`,
      `PMID: ${pmid}`,
      signal,
    );
    return item ? this.transformPayload(item, `pmid:${pmid}`, 0.95) : null;
  }

  private async fetchByArxiv(
    cleanArxiv: string,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const rawId = cleanArxiv.replace(/^arxiv:\s*/i, '').trim();
    const idWithoutVersion = rawId.replace(/v\d+$/i, '');
    const item = await this.fetchSingleItem(
      `https://doi.org/10.48550/arXiv.${encodeURIComponent(idWithoutVersion)}`,
      cleanArxiv,
      signal,
      true,
    );
    if (!item) return null;
    const itemDoi = typeof item.doi === 'string' ? item.doi : '';
    const doi = normalizeDoi(itemDoi) || `10.48550/arXiv.${idWithoutVersion}`;
    return this.transformPayload(item, doi, 0.95);
  }

  private async fetchByDoi(
    doi: string,
    signal?: AbortSignal,
  ): Promise<ProviderResult | null> {
    const payload = await this.fetchSingleItem(
      `https://doi.org/${encodeURIComponent(doi)}`,
      `DOI: ${doi}`,
      signal,
      true,
    );
    return payload ? this.transformPayload(payload, doi, 0.9) : null;
  }

  /**
   * Bulk resolution of up to 50 DOIs in a single OpenAlex HTTP request (`?filter=doi:d1|d2|...&per-page=50`).
   */
  async resolveDoiBatch(
    rawDois: string[],
    signal?: AbortSignal,
  ): Promise<Map<string, ProviderResult | null>> {
    const resultMap = new Map<string, ProviderResult | null>();
    const cleanDois: string[] = [];
    for (const raw of rawDois) {
      const clean = normalizeDoi(raw);
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!resultMap.has(lower)) {
        resultMap.set(lower, null);
        cleanDois.push(clean);
      }
    }
    if (cleanDois.length === 0) return resultMap;

    const filterExpr = cleanDois
      .map((d) => `https://doi.org/${encodeURIComponent(d)}`)
      .join('|');
    const url = this.appendAuthParams(
      `${this.BASE_URL}?filter=doi:${filterExpr}&per-page=${Math.min(50, cleanDois.length)}`,
    );
    const response = await this.executeFetch(url, signal);
    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      return resultMap;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderFetchError(
        `OpenAlex API HTTP ${response.status} for batch DOI resolution`,
        response.status,
        this.parseRetryAfterHeader(response),
      );
    }

    let parsedBatch: unknown;
    try {
      parsedBatch = await response.json();
    } catch (_err) {
      throw new ProviderFetchError(
        'Failed to parse OpenAlex JSON for batch DOI resolution',
        undefined,
        undefined,
        false,
        true,
      );
    }
    const batchResults =
      isRecord(parsedBatch) && Array.isArray(parsedBatch.results)
        ? parsedBatch.results.filter(isRecord)
        : [];
    for (const item of batchResults) {
      if (
        !item ||
        (typeof item.title !== 'string' &&
          typeof item.display_name !== 'string')
      ) {
        continue;
      }
      const itemDoi =
        typeof item.doi === 'string' ? normalizeDoi(item.doi) : undefined;
      if (!itemDoi) continue;
      const lower = itemDoi.toLowerCase();
      resultMap.set(lower, this.transformPayload(item, itemDoi, 0.9));
    }
    return resultMap;
  }

  private async searchByTitle(
    title: string,
    signal?: AbortSignal,
    request?: MetadataRequest,
  ): Promise<ProviderResult | null> {
    const cleanTitle = title.trim();
    if (!cleanTitle) return null;

    let url = `${this.BASE_URL}?filter=title.search:${encodeURIComponent(cleanTitle)}&per-page=5&mailto=${encodeURIComponent(this.mailto)}`;
    if (this.apiKey) {
      url += `&api_key=${encodeURIComponent(this.apiKey)}`;
    }

    const response = await this.executeFetch(url, signal);

    if (response.status === 404) return null;

    if (!response.ok) {
      const retryAfterMs = this.parseRetryAfterHeader(response);
      throw new ProviderFetchError(
        `OpenAlex search HTTP ${response.status} for title: ${cleanTitle}`,
        response.status,
        retryAfterMs,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (_err) {
      throw new ProviderFetchError(
        `Failed to parse OpenAlex search JSON for title: ${cleanTitle}`,
        undefined,
        undefined,
        false,
        true,
      );
    }

    const results =
      isRecord(json) && Array.isArray(json.results)
        ? json.results.filter(isRecord)
        : [];

    const { bestMatch: item, bestScore } = this.rankBestTitleCandidate(
      results,
      cleanTitle,
      (candidate) =>
        typeof candidate.title === 'string'
          ? candidate.title
          : typeof candidate.display_name === 'string'
            ? candidate.display_name
            : undefined,
      TITLE_MATCH_THRESHOLD,
      {
        authorHint: request?.authorHint,
        yearHint: request?.yearHint,
        getAuthors: (candidate) =>
          Array.isArray(candidate.authorships)
            ? candidate.authorships
                .map((a) =>
                  isRecord(a)
                    ? getStringField(a.author, 'display_name')
                    : undefined,
                )
                .filter(Boolean)
            : [],
        getYear: (candidate) =>
          typeof candidate.publication_year === 'number' ||
          typeof candidate.publication_year === 'string'
            ? candidate.publication_year
            : undefined,
      },
    );
    if (!item) {
      this.logger.debug(
        `OpenAlex title search rejected for "${cleanTitle}" (best similarity ${bestScore.toFixed(2)})`,
      );
      return null;
    }

    const itemDoi = typeof item.doi === 'string' ? item.doi : '';
    const identifier =
      normalizeDoi(itemDoi) || (typeof item.id === 'string' ? item.id : '');
    return this.transformPayload(item, identifier, 0.75);
  }

  private transformPayload(
    item: Record<string, unknown>,
    identifier: string,
    confidence: number,
  ): ProviderResult {
    const rawTitle =
      typeof item.title === 'string'
        ? item.title
        : typeof item.display_name === 'string'
          ? item.display_name
          : '';
    const title = cleanBibliographicText(rawTitle) || undefined;

    const authors: string[] = [];
    let firstAuthorInstitution: string | undefined;
    if (Array.isArray(item.authorships)) {
      for (const auth of item.authorships) {
        if (isRecord(auth)) {
          const authorDisplay = getStringField(auth.author, 'display_name');
          if (authorDisplay) {
            authors.push(authorDisplay.trim());
          }
          if (!firstAuthorInstitution && Array.isArray(auth.institutions)) {
            const instDisplay = getStringField(
              auth.institutions[0],
              'display_name',
            );
            if (instDisplay && instDisplay.trim()) {
              firstAuthorInstitution = instDisplay.trim();
            }
          }
        }
      }
    }

    const itemDoi = typeof item.doi === 'string' ? item.doi : '';
    const doi = normalizeDoi(itemDoi);
    const year =
      typeof item.publication_year === 'number' ? item.publication_year : null;

    const primLoc = isRecord(item.primary_location)
      ? item.primary_location
      : undefined;
    const primSource = isRecord(primLoc?.source) ? primLoc.source : undefined;
    const hostVenue = isRecord(item.host_venue) ? item.host_venue : undefined;

    const sourceName =
      getStringField(primSource, 'display_name') ||
      getStringField(hostVenue, 'display_name') ||
      undefined;
    const rawSourceType = primSource?.type;
    const sourceType =
      typeof rawSourceType === 'string' ? rawSourceType.toLowerCase() : '';

    const typeStr =
      typeof item.type === 'string' ? item.type.toLowerCase() : '';
    const typeCrossref =
      typeof item.type_crossref === 'string'
        ? item.type_crossref.toLowerCase()
        : '';
    const OPENALEX_TYPE_MAP: Record<string, string> = {
      article: 'journalArticle',
      review: 'journalArticle',
      letter: 'journalArticle',
      editorial: 'journalArticle',
      erratum: 'journalArticle',
      retraction: 'journalArticle',
      'journal-article': 'journalArticle',
      'proceedings-article': 'conferencePaper',
      'book-chapter': 'bookSection',
      book: 'book',
      monograph: 'book',
      dissertation: 'thesis',
      report: 'report',
      dataset: 'dataset',
      standard: 'standard',
      preprint: 'preprint',
      'posted-content': 'preprint',
      'reference-entry': 'encyclopediaArticle',
    };

    const isPreprint =
      typeStr === 'preprint' ||
      typeStr === 'posted-content' ||
      typeCrossref === 'posted-content' ||
      (sourceType === 'repository' &&
        (!typeStr || typeStr === 'article' || typeStr === 'other'));

    let itemType: string;
    if (isPreprint) {
      itemType = 'preprint';
    } else if (
      typeCrossref === 'proceedings-article' ||
      (typeStr === 'article' && sourceType === 'conference')
    ) {
      itemType = 'conferencePaper';
    } else if (typeStr) {
      itemType = OPENALEX_TYPE_MAP[typeStr] || 'document';
    } else {
      itemType = 'journalArticle';
    }
    const journal =
      isPreprint || itemType === 'bookSection' ? undefined : sourceName;
    const publicationTitle = isPreprint ? undefined : sourceName;
    const proceedingsTitle =
      itemType === 'conferencePaper' ? sourceName : undefined;
    const bookTitle = itemType === 'bookSection' ? sourceName : undefined;

    let abstract: string | undefined;
    if (isRecord(item.abstract_inverted_index)) {
      abstract = this.decodeInvertedIndex(item.abstract_inverted_index);
    }

    const openAccess = isRecord(item.open_access)
      ? item.open_access
      : undefined;
    const openAccessPdfUrl =
      getStringField(openAccess, 'oa_url') ||
      getStringField(primLoc, 'pdf_url') ||
      undefined;

    const canonicalUrl =
      (doi ? `https://doi.org/${doi}` : undefined) ||
      getStringField(primLoc, 'landing_page_url') ||
      (typeof item.id === 'string' ? item.id : undefined);

    const biblio = isRecord(item.biblio) ? item.biblio : {};
    const firstPage = getStringField(biblio, 'first_page');
    const lastPage = getStringField(biblio, 'last_page');
    const pages = normalizePageRange(
      firstPage
        ? lastPage && lastPage !== firstPage
          ? `${firstPage}-${lastPage}`
          : firstPage
        : undefined,
    );
    const publisher =
      getStringField(primSource, 'host_organization_name') || undefined;
    const university =
      itemType === 'thesis'
        ? publisher || sourceName || firstAuthorInstitution
        : undefined;
    const institution =
      itemType === 'report'
        ? publisher || sourceName || firstAuthorInstitution
        : undefined;
    const sourceIssnFirst =
      Array.isArray(primSource?.issn) && typeof primSource.issn[0] === 'string'
        ? primSource.issn[0]
        : undefined;
    const issn =
      getStringField(primSource, 'issn_l') || sourceIssnFirst || undefined;

    const citationCount =
      typeof item.cited_by_count === 'number' && item.cited_by_count > 0
        ? item.cited_by_count
        : undefined;
    const referenceCount =
      typeof item.referenced_works_count === 'number' &&
      item.referenced_works_count > 0
        ? item.referenced_works_count
        : Array.isArray(item.referenced_works) &&
            item.referenced_works.length > 0
          ? item.referenced_works.length
          : undefined;

    const itemIdStr =
      typeof item.id === 'string' ? item.id : title || identifier;

    const rawKeywords: string[] = [];

    if (Array.isArray(item.keywords) && item.keywords.length > 0) {
      for (const rawK of item.keywords.slice(0, 8)) {
        const text =
          typeof rawK === 'string'
            ? rawK
            : getStringField(rawK, 'keyword') ||
              getStringField(rawK, 'display_name') ||
              '';
        const score =
          isRecord(rawK) && typeof rawK.score === 'number' ? rawK.score : 1.0;
        if (text && score >= 0.5) {
          rawKeywords.push(text);
        }
      }
    } else {
      const topicDisplay = getStringField(item.primary_topic, 'display_name');
      if (topicDisplay) {
        rawKeywords.push(topicDisplay);
      }
    }

    const keywords = normalizeTags(rawKeywords);

    const creators = authors.map((name, idx) =>
      parseCreatorString(name, idx, 'author'),
    );

    const language =
      typeof item.language === 'string' && item.language.trim()
        ? item.language.trim()
        : undefined;

    const rawLicense = getStringField(primLoc, 'license');
    const license = rawLicense?.trim() ? rawLicense.trim() : undefined;

    const ids = isRecord(item.ids) ? item.ids : {};
    const rawArxivStr = typeof ids.arxiv === 'string' ? ids.arxiv : undefined;
    let rawArxiv = rawArxivStr
      ? normalizeArxivId(rawArxivStr) ||
        rawArxivStr.replace(/^https?:\/\/arxiv\.org\/abs\//i, '')
      : undefined;
    if (!rawArxiv) {
      const locations = Array.isArray(item.locations)
        ? item.locations.filter(isRecord)
        : [];
      const candidateUrls = [
        primLoc?.landing_page_url,
        primLoc?.pdf_url,
        ...locations.flatMap((loc) => [loc.landing_page_url, loc.pdf_url]),
      ];
      for (const u of candidateUrls) {
        if (typeof u === 'string' && /arxiv\.org|10\.48550\/arxiv\./i.test(u)) {
          const parsedArxiv = normalizeArxivId(u);
          if (parsedArxiv) {
            rawArxiv = parsedArxiv;
            break;
          }
        }
      }
    }
    const rawPmidStr = typeof ids.pmid === 'string' ? ids.pmid : undefined;
    const rawPmid = rawPmidStr
      ? rawPmidStr
          .replace(/^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\//i, '')
          .replace(/\/+$/, '')
      : undefined;
    const rawPmcidStr = typeof ids.pmcid === 'string' ? ids.pmcid : undefined;
    const rawPmcid = rawPmcidStr ? normalizePmcid(rawPmcidStr) : undefined;
    const rawIsbnVal = Array.isArray(ids.isbn) ? ids.isbn[0] : ids.isbn;
    const rawIsbn =
      typeof rawIsbnVal === 'string' ? normalizeIsbn(rawIsbnVal) : undefined;

    const publicationDate =
      typeof item.publication_date === 'string'
        ? item.publication_date
        : undefined;

    const preprintRepo = isPreprint
      ? rawArxiv || /arxiv/i.test(sourceName || '')
        ? 'arXiv'
        : sourceName || undefined
      : undefined;

    return this.buildProviderResult({
      identifier: doi || identifier,
      rawPayload: item,
      confidenceScore: confidence,
      canonicalId: doi ? `doi:${doi}` : `openalex:${itemIdStr}`,
      sourceUrl: canonicalUrl,
      isOpenAccess: Boolean(openAccess?.is_oa),
      openAccessPdfUrl,
      metadata: {
        title,
        authors,
        creators,
        year,
        publicationDate,
        doi: doi || undefined,
        arxivId: rawArxiv,
        pmid: rawPmid,
        ...(rawPmcid ? { pmcid: rawPmcid } : {}),
        ...(rawIsbn ? { isbn: rawIsbn } : {}),
        journal,
        publicationTitle,
        ...(proceedingsTitle ? { proceedingsTitle } : {}),
        ...(bookTitle ? { bookTitle } : {}),
        ...(university ? { university } : {}),
        ...(institution ? { institution } : {}),
        volume: getStringField(biblio, 'volume') || undefined,
        issue: getStringField(biblio, 'issue') || undefined,
        pages,
        publisher: isPreprint
          ? undefined
          : publisher || university || institution,
        repository: preprintRepo,
        archiveId: rawArxiv
          ? `arXiv:${rawArxiv.replace(/^arxiv:\s*/i, '')}`
          : undefined,
        issn,
        abstract,
        citationCount,
        referenceCount,
        itemType,
        url: canonicalUrl,
        language,
        license,
        rights: license,
        keywords: keywords.length ? keywords : undefined,
        tags: keywords.length ? keywords : undefined,
        openAccessPdfUrl,
        ...(typeof item.is_retracted === 'boolean'
          ? { isRetracted: item.is_retracted }
          : {}),
        libraryCatalog: 'OpenAlex',
      },
    });
  }

  private decodeInvertedIndex(index: Record<string, unknown>): string {
    const MAX_ABSTRACT_WORDS = 5000;
    const wordPositions: Array<{ word: string; pos: number }> = [];
    for (const [word, positions] of Object.entries(index)) {
      if (Array.isArray(positions)) {
        for (const pos of positions) {
          if (
            typeof pos === 'number' &&
            Number.isInteger(pos) &&
            pos >= 0 &&
            pos < MAX_ABSTRACT_WORDS &&
            wordPositions.length < MAX_ABSTRACT_WORDS
          ) {
            wordPositions.push({ word, pos });
          }
        }
      }
      if (wordPositions.length >= MAX_ABSTRACT_WORDS) break;
    }

    wordPositions.sort((a, b) => a.pos - b.pos);
    let joined = wordPositions
      .map((wp) => wp.word)
      .join(' ')
      .trim();

    joined = joined.replace(/\s+([.,;:!?%)\]}’'”])/g, '$1');
    joined = joined.replace(/([([{‘'“])\s+/g, '$1');

    return cleanAbstractText(joined) || joined;
  }
}

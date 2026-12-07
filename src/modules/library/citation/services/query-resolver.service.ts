import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  Optional,
  Inject,
} from '@nestjs/common';
import { ReferenceData } from '@/modules/library/citation/types/citation.types';
import {
  normalizeWork,
  RawCslWorkInput,
} from '@/modules/library/citation/domain/citation.domain';
import {
  HttpClient,
  METADATA_PORT,
  normalizeDoi,
  getContactEmail,
  getUserAgent,
  getArrayField,
  getErrorMessage,
  getNumberField,
  getRecordField,
  getStringField,
  isRecord,
  toStringArray,
} from '@/modules/library/core';
import { DoiContentNegotiationService } from './doi-negotiation.service';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';

export interface MetadataPortResolveResult {
  metadata?: Record<string, unknown>;
  provenance?: Record<string, { provider?: string }>;
  queryType?: string;
}

@Injectable()
export class QueryResolverService {
  private readonly logger = new Logger(QueryResolverService.name);

  constructor(
    @Optional()
    private readonly doiService?: DoiContentNegotiationService,
    @Optional()
    @Inject(METADATA_PORT)
    private readonly metadataPort?: {
      resolve: (req: {
        query: string;
        userId?: string;
      }) => Promise<MetadataPortResolveResult | null | undefined>;
    },
    @Optional()
    private readonly httpClient?: HttpClient,
  ) {}

  private get crossRefMailto(): string {
    return getContactEmail();
  }

  private async executeHttpGet(
    url: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Response> {
    if (this.httpClient) {
      const { response } = await this.httpClient.request(url, {
        headers,
        signal,
        timeoutMs: 8000,
      });
      return response;
    }
    return fetch(url, {
      headers,
      signal,
    });
  }

  /**
   * Resolves a DOI via unified MetadataPort first, falling back to CrossRef API.
   */
  async resolveDoi(rawDoi: string): Promise<ReferenceData> {
    const clean = rawDoi
      .trim()
      .replace(/^https?:\/\/doi\.org\//i, '')
      .replace(/^doi:/i, '');
    if (!clean) {
      throw new BadRequestException('Invalid DOI provided');
    }

    if (this.metadataPort) {
      try {
        const resolved = await this.metadataPort.resolve({ query: clean });
        if (
          resolved?.metadata &&
          (resolved.metadata.title || resolved.metadata.doi)
        ) {
          return this.mapItemMetadataToReferenceData(resolved.metadata);
        }
      } catch (err: unknown) {
        const message = getErrorMessage(err, 'Unknown error');
        this.logger.debug(
          `MetadataPort DOI resolution fallback for "${clean}": ${message}`,
        );
      }
    }

    try {
      const mailto = this.crossRefMailto;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const url = `https://api.crossref.org/works/${encodeURIComponent(clean)}?mailto=${encodeURIComponent(mailto)}`;
      const headers = {
        Accept: 'application/json',
        'User-Agent': getUserAgent('Citation'),
      };
      const res = await this.executeHttpGet(url, headers, controller.signal);
      clearTimeout(timeout);

      if (!res.ok) {
        throw new NotFoundException(
          `DOI not found on CrossRef (${res.status})`,
        );
      }

      const json: unknown = await res.json();
      const message = getRecordField(json, 'message') ?? {};
      return normalizeWork(message);
    } catch (err: unknown) {
      if (
        err instanceof NotFoundException ||
        err instanceof BadRequestException
      )
        throw err;
      const errMsg = getErrorMessage(err, 'Unknown error');
      throw new BadRequestException(`Failed to resolve DOI: ${errMsg}`);
    }
  }

  /**
   * Searches CrossRef API for references matching query.
   */
  async searchCrossRef(
    query: string,
    rows: number = 5,
  ): Promise<{ works: ReferenceData[]; totalResults: number }> {
    if (!query?.trim()) {
      return { works: [], totalResults: 0 };
    }

    try {
      const mailto = this.crossRefMailto;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const url = `https://api.crossref.org/works?query=${encodeURIComponent(query.trim())}&rows=${rows}&mailto=${encodeURIComponent(mailto)}`;
      const headers = {
        Accept: 'application/json',
        'User-Agent': getUserAgent('Citation'),
      };
      const res = await this.executeHttpGet(url, headers, controller.signal);
      clearTimeout(timeout);

      if (!res.ok) {
        return { works: [], totalResults: 0 };
      }

      const json: unknown = await res.json();
      const messageObj = getRecordField(json, 'message');
      const rawItems = getArrayField(messageObj, 'items') ?? [];
      const items = rawItems.filter((item): item is Record<string, unknown> =>
        isRecord(item),
      );
      const totalResults =
        getNumberField(messageObj, 'total-results') ?? items.length;
      const works = items.map((item) => normalizeWork(item));
      return { works, totalResults };
    } catch {
      return { works: [], totalResults: 0 };
    }
  }

  public mapItemMetadataToReferenceData(
    metadata: Record<string, unknown>,
  ): ReferenceData {
    let authors: string[] = [];
    const rawAuthors = getArrayField(metadata, 'authors');
    const rawCreators = getArrayField(metadata, 'creators');
    if (rawAuthors && rawAuthors.length > 0) {
      authors = toStringArray(rawAuthors);
    } else if (rawCreators && rawCreators.length > 0) {
      authors = rawCreators
        .filter((c): c is Record<string, unknown> => isRecord(c))
        .map((c) => {
          const name = getStringField(c, 'name');
          if (name) return name;
          const parts = [
            getStringField(c, 'firstName'),
            getStringField(c, 'lastName'),
          ].filter((p): p is string => Boolean(p));
          return parts.join(' ');
        })
        .filter(Boolean);
    }

    let year: number | string | undefined =
      typeof metadata.year === 'number' || typeof metadata.year === 'string'
        ? metadata.year
        : undefined;
    if (
      !year &&
      (typeof metadata.publicationDate === 'string' ||
        typeof metadata.publicationDate === 'number')
    ) {
      const pubDateStr = String(metadata.publicationDate);
      const yearMatch = pubDateStr.match(/\b(\d{4})\b/);
      if (yearMatch) {
        year = parseInt(yearMatch[1], 10);
      } else {
        const parsedYear = new Date(pubDateStr).getUTCFullYear();
        if (!isNaN(parsedYear)) {
          year = parsedYear;
        }
      }
    }

    const combinedTags = normalizeTags([
      ...toStringArray(getArrayField(metadata, 'keywords')),
      ...toStringArray(getArrayField(metadata, 'tags')),
    ]);

    const doiStr =
      typeof metadata.doi === 'string' && metadata.doi.trim()
        ? metadata.doi.trim()
        : undefined;

    const mappedCreators = rawCreators
      ?.filter((c): c is Record<string, unknown> => isRecord(c))
      .map((c) => {
        const firstName = getStringField(c, 'firstName');
        const lastName = getStringField(c, 'lastName');
        return {
          creatorType: getStringField(c, 'creatorType') || 'author',
          name:
            getStringField(c, 'name') ||
            [firstName, lastName]
              .filter((p): p is string => Boolean(p))
              .join(' ')
              .trim(),
          firstName,
          lastName,
        };
      });

    const journalStr = getStringField(metadata, 'journal');
    const pubTitleStr = getStringField(metadata, 'publicationTitle');
    const pubDateStr = getStringField(metadata, 'publicationDate');
    const dateStr = getStringField(metadata, 'date');
    const urlStr = getStringField(metadata, 'url');
    const oaPdfUrlStr = getStringField(metadata, 'openAccessPdfUrl');
    const pdfUrlStr = getStringField(metadata, 'pdfUrl');
    const abstractStr = getStringField(metadata, 'abstract');
    const abstractNoteStr = getStringField(metadata, 'abstractNote');
    const typeStr = getStringField(metadata, 'type');
    const itemTypeStr = getStringField(metadata, 'itemType');
    const citationCountVal =
      typeof metadata.citationCount === 'number' ||
      typeof metadata.citationCount === 'string'
        ? metadata.citationCount
        : undefined;

    return {
      doi: doiStr,
      title: getStringField(metadata, 'title') || '',
      authors: authors.length > 0 ? authors : undefined,
      creators: mappedCreators,
      year,
      journal: journalStr || pubTitleStr,
      publicationTitle: pubTitleStr || journalStr,
      publicationDate: pubDateStr || dateStr,
      publisher: getStringField(metadata, 'publisher'),
      volume: getStringField(metadata, 'volume'),
      issue: getStringField(metadata, 'issue'),
      pages: getStringField(metadata, 'pages'),
      issn: getStringField(metadata, 'issn'),
      isbn: getStringField(metadata, 'isbn'),
      arxivId: getStringField(metadata, 'arxivId'),
      pmid: getStringField(metadata, 'pmid'),
      pmcid: getStringField(metadata, 'pmcid'),
      url:
        urlStr ||
        oaPdfUrlStr ||
        (doiStr ? `https://doi.org/${doiStr}` : undefined),
      openAccessPdfUrl: oaPdfUrlStr || pdfUrlStr,
      abstract: abstractStr || abstractNoteStr,
      citationCount: citationCountVal,
      keywords: combinedTags,
      tags: combinedTags,
      type: typeStr || itemTypeStr || 'journal-article',
      itemType: itemTypeStr || typeStr || 'journalArticle',
      extraFields: getRecordField(metadata, 'extraFields'),
      provenance: getRecordField(metadata, 'provenance'),
    };
  }

  /**
   * Intelligently resolves academic queries (DOI, arXiv ID, PMID, ISBN, URL, or title/keyword search).
   * Gracefully returns { found: false, ... } without throwing 404 exceptions on misses.
   */
  async resolveAcademicQuery(
    rawQuery: string,
    rawDoi?: string,
    userId?: string,
  ): Promise<{
    found: boolean;
    work: ReferenceData | null;
    provider: string;
    queryType:
      | 'doi'
      | 'arxiv'
      | 'title'
      | 'pmid'
      | 'isbn'
      | 'url'
      | 'unknown'
      | (string & {});
  }> {
    const input = (rawDoi || rawQuery || '').trim();
    if (!input) {
      return {
        found: false,
        work: null,
        provider: 'CrossRef',
        queryType: 'unknown',
      };
    }

    // 1. Attempt resolution via the 7-provider unified MetadataPort pipeline
    if (this.metadataPort) {
      try {
        const resolved = await this.metadataPort.resolve({
          query: input,
          userId,
        });

        if (
          resolved?.metadata &&
          (resolved.metadata.title || resolved.metadata.doi)
        ) {
          const work = this.mapItemMetadataToReferenceData(resolved.metadata);
          const firstProv = Object.values(resolved.provenance || {})[0] as
            { provider?: string } | undefined;
          const primaryProvider =
            resolved.provenance?.title?.provider ||
            resolved.provenance?.doi?.provider ||
            firstProv?.provider ||
            'AcademicMetadata';

          return {
            found: true,
            work,
            provider: primaryProvider,
            queryType: (resolved.queryType || 'unknown').toLowerCase(),
          };
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.debug(
          `MetadataPort resolution failed for "${input}": ${message}`,
        );
      }
    }

    // 2. DOI Fallback
    const cleanDoiCandidate = normalizeDoi(input) || input.trim();

    const isDoi = this.doiService
      ? this.doiService.isDoi(cleanDoiCandidate)
      : Boolean(normalizeDoi(cleanDoiCandidate));

    if (isDoi) {
      try {
        const work = await this.resolveDoi(cleanDoiCandidate);
        return {
          found: true,
          work,
          provider: 'CrossRef',
          queryType: 'doi',
        };
      } catch {
        if (this.doiService) {
          try {
            const cslWork =
              await this.doiService.resolveMetadata(cleanDoiCandidate);
            if (cslWork && cslWork.title && cslWork.title !== 'Untitled') {
              return {
                found: true,
                work: cslWork,
                provider: 'doi.org/DataCite',
                queryType: 'doi',
              };
            }
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            this.logger.debug(
              `DOI Content Negotiation failed for "${cleanDoiCandidate}": ${message}`,
            );
          }
        }
      }

      return {
        found: false,
        work: null,
        provider: 'CrossRef',
        queryType: 'doi',
      };
    }

    // 3. Title / Keyword Search via CrossRef
    try {
      const searchRes = await this.searchCrossRef(input, 1);
      if (searchRes.works && searchRes.works.length > 0) {
        const topWork = searchRes.works[0];
        return {
          found: true,
          work: topWork,
          provider: 'CrossRef',
          queryType: 'title',
        };
      }
    } catch (err: unknown) {
      const message = getErrorMessage(err, 'Unknown error');
      this.logger.debug(
        `CrossRef search failed for query "${input}": ${message}`,
      );
    }

    return {
      found: false,
      work: null,
      provider: 'CrossRef',
      queryType: 'title',
    };
  }

  public mapCrossRefMessage(
    message: RawCslWorkInput | null | undefined,
  ): ReferenceData {
    return normalizeWork(message);
  }
}

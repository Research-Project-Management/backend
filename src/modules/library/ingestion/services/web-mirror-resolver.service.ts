import { Injectable, Logger, Optional } from '@nestjs/common';
import { MirrorBibliographicMetadata } from '@/modules/library/ingestion/types/metadata.types';
import { HttpClient, cleanAbstractText } from '@/modules/library/core';
import { CrossRefProvider } from '@/modules/library/ingestion/providers/crossref.provider';
import { ArxivProvider } from '@/modules/library/ingestion/providers/arxiv.provider';
import { OpenAlexProvider } from '@/modules/library/ingestion/providers/openalex.provider';
import {
  getNumberField,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

type EnrichedMirrorBibliographicMetadata = MirrorBibliographicMetadata & {
  volume?: string;
  issue?: string;
  pages?: string;
  publisher?: string;
  isbn?: string;
  issn?: string;
  arxivId?: string;
  publicationDate?: string;
  itemType?: string;
  keywords?: string[];
  creators?: unknown[];
};

/**
 * Open Academic Mirror Resolver Service (Ladder Step 2).
 * Queries public, free academic APIs (EuropePMC, CrossRef, arXiv, OpenAlex)
 * to resolve authoritative bibliographic metadata and Open Access PDFs
 * without triggering publisher anti-bot WAFs.
 */
@Injectable()
export class WebMirrorResolverService {
  private readonly logger = new Logger(WebMirrorResolverService.name);

  constructor(
    @Optional() private readonly httpClient?: HttpClient,
    @Optional() private readonly crossRefProvider?: CrossRefProvider,
    @Optional() private readonly arxivProvider?: ArxivProvider,
    @Optional() private readonly openAlexProvider?: OpenAlexProvider,
  ) {}

  private mapProviderResultToMirror(
    metadata: Record<string, unknown>,
    sourceMirror: 'CrossRef' | 'arXiv' | 'OpenAlex',
    fallbackDoi?: string,
  ): EnrichedMirrorBibliographicMetadata | null {
    const title =
      typeof metadata.title === 'string' ? metadata.title.trim() : '';
    if (!title) return null;
    const authors = Array.isArray(metadata.authors)
      ? metadata.authors.filter(
          (a): a is string => typeof a === 'string' && Boolean(a),
        )
      : undefined;
    const creators = Array.isArray(metadata.creators)
      ? metadata.creators
      : undefined;
    const keywords = Array.isArray(metadata.keywords)
      ? metadata.keywords.filter(
          (k): k is string => typeof k === 'string' && Boolean(k),
        )
      : Array.isArray(metadata.tags)
        ? metadata.tags.filter(
            (t): t is string => typeof t === 'string' && Boolean(t),
          )
        : undefined;
    const journal =
      (typeof metadata.journal === 'string' && metadata.journal) ||
      (typeof metadata.publicationTitle === 'string' &&
        metadata.publicationTitle) ||
      (typeof metadata.publisher === 'string' && metadata.publisher) ||
      undefined;
    const pdfUrl =
      (typeof metadata.openAccessPdfUrl === 'string' &&
        metadata.openAccessPdfUrl) ||
      (typeof metadata.pdfUrl === 'string' && metadata.pdfUrl) ||
      undefined;
    return {
      title,
      abstract:
        typeof metadata.abstract === 'string' ? metadata.abstract : undefined,
      authors: authors && authors.length > 0 ? authors : undefined,
      creators: creators && creators.length > 0 ? creators : undefined,
      year: typeof metadata.year === 'number' ? metadata.year : undefined,
      publicationDate:
        typeof metadata.publicationDate === 'string'
          ? metadata.publicationDate
          : undefined,
      doi: (typeof metadata.doi === 'string' && metadata.doi) || fallbackDoi,
      pmid: typeof metadata.pmid === 'string' ? metadata.pmid : undefined,
      pmcid: typeof metadata.pmcid === 'string' ? metadata.pmcid : undefined,
      arxivId:
        typeof metadata.arxivId === 'string' ? metadata.arxivId : undefined,
      isbn: typeof metadata.isbn === 'string' ? metadata.isbn : undefined,
      issn: typeof metadata.issn === 'string' ? metadata.issn : undefined,
      volume:
        typeof metadata.volume === 'string' ||
        typeof metadata.volume === 'number'
          ? String(metadata.volume)
          : undefined,
      issue:
        typeof metadata.issue === 'string' || typeof metadata.issue === 'number'
          ? String(metadata.issue)
          : undefined,
      pages: typeof metadata.pages === 'string' ? metadata.pages : undefined,
      publisher:
        typeof metadata.publisher === 'string' ? metadata.publisher : undefined,
      itemType:
        typeof metadata.itemType === 'string' ? metadata.itemType : undefined,
      keywords: keywords && keywords.length > 0 ? keywords : undefined,
      journal,
      isOpenAccess: sourceMirror === 'arXiv' || Boolean(pdfUrl),
      pdfUrl,
      sourceMirror,
    };
  }

  /**
   * Ladder Step 2: Query EuropePMC public open API to resolve metadata without WAF interference.
   */
  async resolveOpenMirror(
    doi?: string,
    pmid?: string,
    pmcid?: string,
  ): Promise<MirrorBibliographicMetadata | null> {
    if (!doi && !pmid && !pmcid) return null;

    try {
      const rawQuery = doi
        ? `DOI:"${doi}"`
        : pmid
          ? `EXT_ID:${pmid}`
          : `PMC:${pmcid}`;
      const endpoint = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(rawQuery)}&format=json&resultType=core`;

      const signal = AbortSignal.timeout(6000);
      const headers = { Accept: 'application/json' };
      const res = this.httpClient
        ? (
            await this.httpClient.request(endpoint, {
              headers,
              signal,
              timeoutMs: 6000,
            })
          ).response
        : await fetch(endpoint, {
            headers,
            signal,
          });

      if (!res.ok) {
        if (doi) return this.resolveCrossRef(doi);
        return null;
      }

      const rawJson: unknown = await res.json();
      const resultList =
        isRecord(rawJson) && isRecord(rawJson.resultList)
          ? rawJson.resultList
          : undefined;
      const firstHit: unknown =
        resultList && Array.isArray(resultList.result)
          ? resultList.result[0]
          : undefined;
      const recordTitle = isRecord(firstHit)
        ? getStringField(firstHit, 'title')
        : undefined;
      if (!isRecord(firstHit) || !recordTitle) {
        if (doi) return this.resolveCrossRef(doi);
        return null;
      }

      const authors: string[] = [];
      const authorList = isRecord(firstHit.authorList)
        ? firstHit.authorList
        : undefined;
      if (authorList && Array.isArray(authorList.author)) {
        for (const rawAuthor of authorList.author) {
          if (!isRecord(rawAuthor)) continue;
          const fullName = getStringField(rawAuthor, 'fullName');
          const lastName = getStringField(rawAuthor, 'lastName');
          const firstName = getStringField(rawAuthor, 'firstName');
          if (fullName) authors.push(fullName.trim());
          else if (lastName) {
            authors.push(
              `${firstName ? firstName + ' ' : ''}${lastName}`.trim(),
            );
          }
        }
      } else {
        const authorString = getStringField(firstHit, 'authorString');
        if (authorString) {
          authors.push(
            ...authorString
              .split(/,\s*(?:and\s+)?/)
              .map((s: string) => s.trim())
              .filter(Boolean),
          );
        }
      }

      let pdfUrl: string | undefined;
      const fullTextUrlList = isRecord(firstHit.fullTextUrlList)
        ? firstHit.fullTextUrlList
        : undefined;
      if (fullTextUrlList && Array.isArray(fullTextUrlList.fullTextUrl)) {
        for (const rawEntry of fullTextUrlList.fullTextUrl) {
          if (!isRecord(rawEntry)) continue;
          const entryUrl = getStringField(rawEntry, 'url');
          const docStyle = getStringField(rawEntry, 'documentStyle');
          if (
            entryUrl &&
            (docStyle === 'pdf' || entryUrl.toLowerCase().endsWith('.pdf'))
          ) {
            pdfUrl = entryUrl;
            break;
          }
        }
      }

      const abstractText = getStringField(firstHit, 'abstractText');
      const cleanAbstract = abstractText
        ? cleanAbstractText(abstractText.replace(/<[^>]+>/g, ' '))
        : undefined;

      const keywordList = isRecord(firstHit.keywordList)
        ? firstHit.keywordList
        : undefined;
      const keywords =
        keywordList && Array.isArray(keywordList.keyword)
          ? keywordList.keyword.filter(
              (k): k is string => typeof k === 'string' && Boolean(k),
            )
          : undefined;

      const journalInfo = isRecord(firstHit.journalInfo)
        ? firstHit.journalInfo
        : undefined;
      const journalRec =
        journalInfo && isRecord(journalInfo.journal)
          ? journalInfo.journal
          : undefined;
      const bookDetails = isRecord(firstHit.bookOrReportDetails)
        ? firstHit.bookOrReportDetails
        : undefined;
      const pubYear = getStringField(firstHit, 'pubYear');
      const publisher = bookDetails
        ? getStringField(bookDetails, 'publisher')
        : undefined;

      const mirrorResult: EnrichedMirrorBibliographicMetadata = {
        title: recordTitle.replace(/<[^>]+>/g, '').trim(),
        abstract: cleanAbstract,
        authors: authors.length > 0 ? authors : undefined,
        year: pubYear ? parseInt(pubYear, 10) : undefined,
        publicationDate:
          getStringField(firstHit, 'firstPublicationDate') || pubYear,
        doi: getStringField(firstHit, 'doi') || doi,
        pmid: getStringField(firstHit, 'pmid') || pmid,
        pmcid: getStringField(firstHit, 'pmcid') || pmcid,
        journal:
          getStringField(firstHit, 'journalTitle') ||
          (journalRec ? getStringField(journalRec, 'title') : undefined) ||
          publisher,
        publisher,
        volume:
          getStringField(firstHit, 'journalVolume') ||
          (journalInfo ? getStringField(journalInfo, 'volume') : undefined),
        issue:
          getStringField(firstHit, 'issue') ||
          (journalInfo ? getStringField(journalInfo, 'issue') : undefined),
        pages: getStringField(firstHit, 'pageInfo'),
        issn:
          getStringField(firstHit, 'journalIssn') ||
          (journalRec ? getStringField(journalRec, 'issn') : undefined),
        keywords: keywords && keywords.length > 0 ? keywords : undefined,
        itemType: 'journalArticle',
        isOpenAccess: getStringField(firstHit, 'isOpenAccess') === 'Y',
        pdfUrl,
        sourceMirror: 'EuropePMC',
      };
      return mirrorResult;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(
        `Open mirror resolution failed for DOI "${doi}" / PMID "${pmid}": ${msg}`,
      );
      if (doi) {
        return this.resolveCrossRef(doi);
      }
      return null;
    }
  }

  /**
   * Free & Open CrossRef Works API mirror resolver (0đ, polite pool).
   * Delegates to CrossRefProvider.
   */
  async resolveCrossRef(
    doi: string,
  ): Promise<MirrorBibliographicMetadata | null> {
    if (!this.crossRefProvider) return null;
    try {
      const targetDoi = doi.replace(/v\d+$/i, '');
      const res = await this.crossRefProvider.resolve(
        { query: targetDoi, queryType: 'DOI' },
        AbortSignal.timeout(6000),
      );
      if (res?.metadata) {
        return this.mapProviderResultToMirror(
          res.metadata,
          'CrossRef',
          targetDoi,
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(
        `CrossRefProvider resolution failed for DOI "${doi}": ${msg}`,
      );
    }
    return null;
  }

  /**
   * Free & Open arXiv Export API resolver (0đ, polite open mirror).
   * Delegates to ArxivProvider.
   */
  async resolveArxiv(
    arxivId: string,
  ): Promise<MirrorBibliographicMetadata | null> {
    if (!this.arxivProvider) return null;
    try {
      const res = await this.arxivProvider.resolve(
        { query: arxivId, queryType: 'ARXIV' },
        AbortSignal.timeout(6000),
      );
      if (res?.metadata) {
        return this.mapProviderResultToMirror(res.metadata, 'arXiv');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(
        `ArxivProvider resolution failed for ID "${arxivId}": ${msg}`,
      );
    }
    return null;
  }

  /**
   * Free & Open OpenReview API v2 / v1 resolver for `openreview.net/forum?id=...` or `openreview.net/pdf?id=...` URLs.
   */
  async resolveOpenReview(
    url: string,
  ): Promise<MirrorBibliographicMetadata | null> {
    const match = url.match(
      /openreview\.net\/(?:forum|pdf|document)\?id=([A-Za-z0-9_-]+)/i,
    );
    if (!match?.[1]) return null;
    const forumId = match[1];

    try {
      const endpoint = `https://api2.openreview.net/notes?id=${encodeURIComponent(forumId)}`;
      const signal = AbortSignal.timeout(6000);
      const headers = { Accept: 'application/json' };
      const res = this.httpClient
        ? (
            await this.httpClient.request(endpoint, {
              headers,
              signal,
              timeoutMs: 6000,
            })
          ).response
        : await fetch(endpoint, { headers, signal });

      if (!res.ok) return null;
      const rawData: unknown = await res.json();
      const firstNote: unknown =
        isRecord(rawData) && Array.isArray(rawData.notes)
          ? rawData.notes[0]
          : undefined;
      const note = isRecord(firstNote) ? firstNote : undefined;
      const content = note && isRecord(note.content) ? note.content : undefined;
      if (!content) return null;

      const unwrap = (v: unknown): unknown =>
        isRecord(v) && 'value' in v ? v.value : v;

      const rawTitle = unwrap(content.title);
      const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
      if (!title) return null;

      const rawAbstract = unwrap(content.abstract);
      const abstract =
        typeof rawAbstract === 'string'
          ? cleanAbstractText(rawAbstract)
          : undefined;

      const rawAuthors = unwrap(content.authors);
      const authors = Array.isArray(rawAuthors)
        ? rawAuthors
            .filter((a): a is string => typeof a === 'string')
            .map((a) => a.trim())
            .filter(Boolean)
        : undefined;

      const rawKeywords = unwrap(content.keywords);
      const keywords = Array.isArray(rawKeywords)
        ? rawKeywords
            .filter((k): k is string => typeof k === 'string')
            .map((k) => k.trim())
            .filter(Boolean)
        : undefined;

      const rawVenue = unwrap(content.venue ?? content.venueid);
      const journal =
        typeof rawVenue === 'string' &&
        rawVenue.trim() &&
        !rawVenue.includes('/')
          ? rawVenue.trim()
          : 'OpenReview';

      const timestamp = note
        ? getNumberField(note, 'pdate') ||
          getNumberField(note, 'cdate') ||
          getNumberField(note, 'tmdate')
        : undefined;
      const year =
        typeof timestamp === 'number' && timestamp > 0
          ? new Date(timestamp).getUTCFullYear()
          : undefined;

      const mirrorResult: EnrichedMirrorBibliographicMetadata = {
        title,
        abstract,
        authors: authors && authors.length > 0 ? authors : undefined,
        year,
        journal,
        keywords: keywords && keywords.length > 0 ? keywords : undefined,
        itemType: 'conferencePaper',
        isOpenAccess: true,
        pdfUrl: `https://openreview.net/pdf?id=${forumId}`,
        sourceMirror: 'OpenAlex',
      };
      return mirrorResult;
    } catch {
      return null;
    }
  }

  /**
   * Free & Open OpenAlex Works API resolver (0đ, polite pool).
   * Delegates to OpenAlexProvider.
   */
  async resolveOpenAlex(target: {
    doi?: string;
    pmid?: string;
    pmcid?: string;
    url?: string;
  }): Promise<MirrorBibliographicMetadata | null> {
    if (target.url && /openreview\.net\//i.test(target.url)) {
      const openReviewHit = await this.resolveOpenReview(target.url);
      if (openReviewHit) return openReviewHit;
    }
    if (!this.openAlexProvider) return null;
    try {
      const signal = AbortSignal.timeout(6000);
      const res = target.doi
        ? await this.openAlexProvider.resolve(
            { query: target.doi, queryType: 'DOI' },
            signal,
          )
        : target.pmid
          ? await this.openAlexProvider.resolve(
              { query: target.pmid, queryType: 'PMID' },
              signal,
            )
          : target.pmcid
            ? await this.openAlexProvider.fetchByPmcid(target.pmcid, signal)
            : target.url
              ? await this.openAlexProvider.fetchByUrl(target.url, signal)
              : null;

      if (res?.metadata) {
        return this.mapProviderResultToMirror(
          res.metadata,
          'OpenAlex',
          target.doi,
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.debug(`OpenAlexProvider resolution failed: ${msg}`);
    }
    return null;
  }
}

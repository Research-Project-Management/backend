import { Logger, Injectable, Inject, Optional } from '@nestjs/common';
import {
  HttpClient,
  normalizeDoi,
  normalizePmid,
  getContactEmail,
  getUserAgent,
} from '@/modules/library/core';
import {
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import {
  RetractionDetails,
  RetractionLookupResult,
  RETRACTION_DATABASE_PORT,
  IRetractionDatabasePort,
} from '@/modules/library/ingestion/types/ingestion.types';

@Injectable()
export class RetractionScannerProvider {
  private readonly logger = new Logger(RetractionScannerProvider.name);

  async checkRetraction(
    doi?: string | null,
    pmid?: string | null,
    options?: { localOnly?: boolean },
  ): Promise<RetractionLookupResult> {
    return this.lookup(doi, pmid, options);
  }
  constructor(
    @Inject(RETRACTION_DATABASE_PORT)
    private readonly retractionDb: IRetractionDatabasePort,
    @Optional() private readonly httpClient?: HttpClient,
  ) {}

  /**
   * Looks a paper up by DOI and/or PMID only.
   * Order: local Retraction Watch dataset / in-memory index, then Crossref.
   */
  async lookup(
    doi?: string | null,
    pmid?: string | null,
    options?: { localOnly?: boolean },
  ): Promise<RetractionLookupResult> {
    const cleanDoiVal = doi
      ? normalizeDoi(doi) || doi.trim().toLowerCase()
      : undefined;
    const cleanPmidVal = pmid ? normalizePmid(pmid) || pmid.trim() : undefined;

    if (!cleanDoiVal && !cleanPmidVal) {
      return { status: 'unknown' };
    }

    const localResult = await this.retractionDb.checkRetraction(
      cleanDoiVal,
      cleanPmidVal,
    );
    if (localResult === false) return { status: 'clean' };
    if (localResult) return { status: 'retracted', details: localResult };

    if (options?.localOnly) {
      return { status: 'unknown' };
    }

    if (cleanDoiVal || cleanPmidVal) {
      try {
        const { retraction, isVerifiedClean } =
          await this.queryOnlineRetraction(cleanDoiVal, cleanPmidVal);
        if (retraction) {
          const isRetracted =
            retraction.nature === 'retraction' ||
            retraction.nature === 'Retraction' ||
            retraction.nature === 'manual';
          if (cleanDoiVal && isRetracted) {
            await this.retractionDb.saveRetraction(
              cleanDoiVal,
              retraction,
              cleanPmidVal,
            );
          }
          return { status: 'retracted', details: retraction };
        }
        if (isVerifiedClean) {
          if (cleanDoiVal) {
            await this.retractionDb.saveClean(cleanDoiVal, cleanPmidVal);
          }
          return { status: 'clean' };
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(
          `Online retraction scan for ${cleanDoiVal || cleanPmidVal} skipped/failed: ${msg}`,
        );
      }
    }

    return { status: 'unknown' };
  }

  /**
   * Enterprise Online Retraction Detection (Standardized via OpenAlex & CrossRef):
   * 1. OpenAlex API: Ingests the entire Retraction Watch database (~55,000+ papers). Catches historical and preprint retractions.
   * 2. CrossRef CrossMark API: Real-time publisher update-to notices and retraction assertions.
   */
  private async executeFetch(
    url: string,
    options?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<{ response: Response; attempts: number }> {
    if (this.httpClient) {
      const res = await this.httpClient.request(url, {
        signal: options?.signal ?? undefined,
        headers: options?.headers,
      });
      return { response: res.response, attempts: 1 };
    }
    const response = await fetch(url, options);
    return { response, attempts: 1 };
  }

  private async queryOnlineRetraction(
    doi?: string | null,
    pmid?: string | null,
  ): Promise<{
    retraction: RetractionDetails | null;
    isVerifiedClean: boolean;
  }> {
    const mailto = getContactEmail();
    let oaVerifiedClean = false;
    let resolvedDoi = doi;

    // Tier 1: Check OpenAlex (Full Retraction Watch Registry)
    try {
      const openalexTarget = resolvedDoi
        ? `https://doi.org/${resolvedDoi}`
        : pmid
          ? `pmid:${pmid}`
          : null;

      if (openalexTarget) {
        const oaUrl = `https://api.openalex.org/works/${encodeURIComponent(openalexTarget)}?mailto=${encodeURIComponent(mailto)}`;
        const oaHeaders = {
          'User-Agent': getUserAgent('RetractionScanner'),
          Accept: 'application/json',
        };
        const oaSignal = AbortSignal.timeout(3500);
        const { response: oaRes } = await this.executeFetch(oaUrl, {
          headers: oaHeaders,
          signal: oaSignal,
        });

        if (oaRes.ok) {
          const parsedOa: unknown = await oaRes.json();
          const oaData = isRecord(parsedOa) ? parsedOa : null;
          if (!resolvedDoi && oaData) {
            const rawOaDoi = getStringField(oaData, 'doi');
            resolvedDoi = normalizeDoi(rawOaDoi) || resolvedDoi;
          }
          if (oaData?.is_retracted === true) {
            const oaDoi = getStringField(oaData, 'doi');
            const oaPubDate = getStringField(oaData, 'publication_date');
            return {
              retraction: {
                nature: 'retraction',
                reason:
                  'Retracted according to Retraction Watch & OpenAlex global registry',
                noticeUrl: oaDoi
                  ? oaDoi.startsWith('http')
                    ? oaDoi
                    : `https://doi.org/${oaDoi}`
                  : undefined,
                date: oaPubDate || undefined,
                source: 'openalex',
              },
              isVerifiedClean: false,
            };
          }
          if (oaData?.is_retracted === false) {
            oaVerifiedClean = true;
          }
        } else {
          await oaRes.body?.cancel().catch(() => {});
        }
      }
    } catch (oaErr: unknown) {
      const msg = oaErr instanceof Error ? oaErr.message : String(oaErr);
      this.logger.debug(
        `[RetractionScanner] OpenAlex check skipped/failed: ${msg}`,
      );
    }

    // Tier 2: Check CrossRef CrossMark (Real-Time Publisher Notices)
    if (resolvedDoi) {
      try {
        const crUrl = `https://api.crossref.org/works/${encodeURIComponent(resolvedDoi)}?mailto=${encodeURIComponent(mailto)}`;
        const crHeaders = {
          'User-Agent': getUserAgent('RetractionScanner'),
          Accept: 'application/json',
        };
        const crSignal = AbortSignal.timeout(3500);
        const { response: crRes } = await this.executeFetch(crUrl, {
          headers: crHeaders,
          signal: crSignal,
        });

        if (crRes.ok) {
          const parsedCr: unknown = await crRes.json();
          const crData = isRecord(parsedCr) ? parsedCr : null;
          const message = isRecord(crData?.message)
            ? crData.message
            : undefined;

          const updateTo = [
            ...(Array.isArray(message?.['updated-by'])
              ? message['updated-by'].filter(isRecord)
              : []),
            ...(Array.isArray(message?.['update-to'])
              ? message['update-to'].filter(isRecord)
              : []),
          ];
          if (updateTo.length > 0) {
            let bestNotice: RetractionDetails | null = null;
            let bestRank = 0;

            for (const update of updateTo) {
              const updateType = (
                getStringField(update, 'type') || ''
              ).toLowerCase();
              const rawUpdateDoi = getStringField(update, 'doi');
              const updateNoticeUrl = rawUpdateDoi
                ? rawUpdateDoi.startsWith('http')
                  ? rawUpdateDoi
                  : `https://doi.org/${rawUpdateDoi}`
                : undefined;
              const updateLabel = getStringField(update, 'label');
              const updateDate = getStringField(update.updated, 'date-time');
              if (
                updateType === 'retraction' ||
                updateType === 'withdrawal' ||
                updateType === 'removal'
              ) {
                return {
                  retraction: {
                    nature: 'retraction',
                    reason: updateLabel || 'Retracted by publisher',
                    noticeUrl: updateNoticeUrl,
                    date: updateDate || undefined,
                    source: 'crossref',
                  },
                  isVerifiedClean: false,
                };
              }
              if (
                (updateType === 'expression_of_concern' ||
                  updateType === 'expression-of-concern' ||
                  updateType === 'concern') &&
                bestRank < 2
              ) {
                bestRank = 2;
                bestNotice = {
                  nature: 'expression_of_concern',
                  reason:
                    updateLabel || 'Publisher issued expression of concern',
                  noticeUrl: updateNoticeUrl,
                  date: updateDate || undefined,
                  source: 'crossref',
                };
              }
              if (
                updateType === 'erratum' &&
                Boolean(updateNoticeUrl) &&
                bestRank < 1
              ) {
                bestRank = 1;
                bestNotice = {
                  nature: 'correction',
                  reason: updateLabel || 'Publisher issued correction/erratum',
                  noticeUrl: updateNoticeUrl,
                  date: updateDate || undefined,
                  source: 'crossref',
                };
              }
            }

            if (bestNotice) {
              return {
                retraction: bestNotice,
                isVerifiedClean: false,
              };
            }
          }

          const assertions = message?.assertion;
          if (Array.isArray(assertions)) {
            for (const ass of assertions) {
              const name = (getStringField(ass, 'name') || '').toLowerCase();
              if (name === 'retraction' || name === 'retracted') {
                return {
                  retraction: {
                    nature: 'retraction',
                    reason:
                      getStringField(ass, 'value') ||
                      'Publisher retraction notice recorded',
                    source: 'crossref',
                  },
                  isVerifiedClean: false,
                };
              }
            }
          }

          return { retraction: null, isVerifiedClean: true };
        } else {
          await crRes.body?.cancel().catch(() => {});
        }
      } catch (crErr: unknown) {
        const msg = crErr instanceof Error ? crErr.message : String(crErr);
        this.logger.debug(
          `[RetractionScanner] Crossref check failed for DOI "${resolvedDoi}": ${msg}`,
        );
      }
    }

    return { retraction: null, isVerifiedClean: oaVerifiedClean };
  }
}

import { createHash } from 'node:crypto';
import {
  Injectable,
  Logger,
  Inject,
  Optional,
  ForbiddenException,
} from '@nestjs/common';
import { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';
import {
  EXTRACTION_FACADE,
  IExtractionFacade,
  cleanPdfTitle,
  inferItemTypeFromPdfSignals,
} from '@/modules/library/core';
import { SubmissionPayload } from '@/modules/library/ingestion/types/ingestion.types';
import { MetadataCandidate } from '@/modules/library/ingestion/types/metadata.types';
import { NormalizationPolicy } from '@/modules/library/ingestion/domain/normalization.policy';
import { createCandidate } from '../domain/metadata-validation.policy';
import { isRecord } from '@/modules/library/core/domain/type-guards.domain';

export { cleanPdfTitle };

function toExtractedPdfMetadata(raw: unknown): ExtractedPdfMetadata {
  if (!isRecord(raw)) return {};
  const out: ExtractedPdfMetadata = { ...raw };
  const strFields = [
    'title',
    'doi',
    'arxivId',
    'isbn',
    'publicationDate',
    'publisher',
    'publicationTitle',
    'journal',
    'pages',
    'engineUsed',
    'conferenceName',
    'bookTitle',
    'itemType',
    'rawText',
    'creationDate',
  ] as const;
  for (const k of strFields) {
    if (typeof raw[k] !== 'string') delete out[k];
  }
  for (const k of [
    'year',
    'referenceCount',
    'citationCount',
    'numberOfPages',
    'qualityScore',
  ] as const) {
    if (typeof raw[k] !== 'number') delete out[k];
  }
  if (typeof raw.isSelfSufficient !== 'boolean') delete out.isSelfSufficient;
  if (!isRecord(raw.extraFields)) delete out.extraFields;
  const isCreatorEntry = (
    v: unknown,
  ): v is NonNullable<ExtractedPdfMetadata['authors']>[number] =>
    typeof v === 'string' || isRecord(v);
  out.authors = Array.isArray(raw.authors)
    ? raw.authors.filter(isCreatorEntry)
    : undefined;
  out.creators = Array.isArray(raw.creators)
    ? raw.creators.filter(isCreatorEntry)
    : undefined;
  out.tags = Array.isArray(raw.tags)
    ? raw.tags.filter((t): t is string => typeof t === 'string')
    : undefined;
  out.keywords = Array.isArray(raw.keywords)
    ? raw.keywords.filter((t): t is string => typeof t === 'string')
    : undefined;
  out.notes = Array.isArray(raw.notes)
    ? raw.notes.filter(
        (n): n is string | { content?: string } =>
          typeof n === 'string' || isRecord(n),
      )
    : undefined;
  return out;
}

export interface ExtractedPdfMetadata {
  title?: string;
  authors?: Array<
    | string
    | {
        fullName?: string | null;
        name?: string | null;
        firstName?: string | null;
        lastName?: string | null;
      }
  >;
  creators?: Array<
    | string
    | {
        fullName?: string | null;
        name?: string | null;
        firstName?: string | null;
        lastName?: string | null;
      }
  >;
  doi?: string;
  arxivId?: string;
  isbn?: string;
  year?: number;
  publicationDate?: string;
  publisher?: string;
  publicationTitle?: string;
  journal?: string;
  pages?: string;
  tags?: string[];
  keywords?: string[];
  referenceCount?: number;
  citationCount?: number;
  notes?: Array<string | { content?: string }>;
  extraFields?: Record<string, unknown>;
  numberOfPages?: number;
  isSelfSufficient?: boolean;
  qualityScore?: number;
  engineUsed?: string;
  conferenceName?: string;
  bookTitle?: string;
  itemType?: string;
  rawText?: string;
  creationDate?: string;
  [key: string]: unknown;
}

function mergeExtractedPdfMetadata(
  primary: ExtractedPdfMetadata,
  fallback?: ExtractedPdfMetadata,
): ExtractedPdfMetadata {
  if (!fallback || Object.keys(fallback).length === 0) return primary;
  if (Object.keys(primary).length === 0) return fallback;

  const merged: Record<string, unknown> = { ...primary };
  const primaryRec: Record<string, unknown> = primary;
  const fallbackProv = isRecord(fallback.fieldProvenance)
    ? fallback.fieldProvenance
    : {};
  const mergedProv: Record<string, unknown> = {
    ...(isRecord(primaryRec.fieldProvenance) ? primaryRec.fieldProvenance : {}),
  };

  for (const [k, v] of Object.entries(fallback)) {
    if (k === 'fieldProvenance' || v === undefined || v === null || v === '')
      continue;
    if (Array.isArray(v) && v.length === 0) continue;
    const cur = primaryRec[k];
    const isCurEmpty =
      cur === undefined ||
      cur === null ||
      cur === '' ||
      (Array.isArray(cur) && cur.length === 0) ||
      (k === 'title' && cur === 'Uploaded Document');
    if (isCurEmpty) {
      merged[k] = v;
      if (fallbackProv[k] && !mergedProv[k]) {
        mergedProv[k] = fallbackProv[k];
      }
    }
  }
  if (Object.keys(mergedProv).length > 0) {
    merged.fieldProvenance = mergedProv;
  }
  return merged;
}

const PDF_CONTENT_CACHE_MAX_ENTRIES = 500;
const PDF_CONTENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class IdentifyFileResolver {
  private readonly logger = new Logger(IdentifyFileResolver.name);
  private readonly contentHashCache = new Map<
    string,
    { metadata: ExtractedPdfMetadata; expiresAt: number }
  >();
  private readonly inFlightExtractions = new Map<
    string,
    Promise<ExtractedPdfMetadata>
  >();

  constructor(
    private readonly normalizer: NormalizationPolicy,
    @Optional() @Inject(FILES_PORT) private readonly filesPort?: IFilesPort,
    @Optional()
    @Inject(EXTRACTION_FACADE)
    private readonly extractionFacade?: IExtractionFacade,
  ) {}

  private cloneMetadata(meta: ExtractedPdfMetadata): ExtractedPdfMetadata {
    return {
      ...meta,
      ...(meta.extraFields ? { extraFields: { ...meta.extraFields } } : {}),
      ...(Array.isArray(meta.authors) ? { authors: [...meta.authors] } : {}),
      ...(Array.isArray(meta.creators) ? { creators: [...meta.creators] } : {}),
    };
  }

  private async mergeFallbackDocumentMetadata(
    fileBuffer: Buffer,
    current: ExtractedPdfMetadata,
  ): Promise<ExtractedPdfMetadata> {
    const extractedDoc =
      await this.extractionFacade?.extractDocumentFromBuffer?.(fileBuffer, {
        maxPages: 3,
        headerOnly: true,
        skipTrustedExtraction: true,
      });
    const docMeta = toExtractedPdfMetadata(
      extractedDoc?.metadata || extractedDoc,
    );
    return mergeExtractedPdfMetadata(current, docMeta);
  }

  private async extractBufferMetadataOnce(
    fileBuffer: Buffer,
  ): Promise<ExtractedPdfMetadata> {
    const contentHash = createHash('sha256').update(fileBuffer).digest('hex');
    const now = Date.now();
    const cached = this.contentHashCache.get(contentHash);
    if (cached && cached.expiresAt > now) {
      return this.cloneMetadata(cached.metadata);
    }
    if (cached) {
      this.contentHashCache.delete(contentHash);
    }

    const existingInFlight = this.inFlightExtractions.get(contentHash);
    if (existingInFlight) {
      const shared = await existingInFlight;
      return this.cloneMetadata(shared);
    }

    const task = (async (): Promise<ExtractedPdfMetadata> => {
      let result: ExtractedPdfMetadata = {};

      if (this.extractionFacade?.extractTrustedMetadata) {
        // Pass undefined for filename so global content-hash cache remains 100% pure content-derived
        let trusted: Awaited<
          ReturnType<
            NonNullable<typeof this.extractionFacade>['extractTrustedMetadata']
          >
        > | null = null;
        try {
          trusted = await this.extractionFacade.extractTrustedMetadata(
            fileBuffer,
            undefined,
          );
        } catch (_err) {
          // Fall through to header document extraction
        }
        if (trusted?.metadata) {
          result = {
            ...toExtractedPdfMetadata(trusted.metadata),
            isSelfSufficient: trusted.isSelfSufficient,
            qualityScore: trusted.quality?.totalScore,
            engineUsed: trusted.provenance?.engineUsed,
          };
        }
      }

      const needsDocumentFallback =
        Object.keys(result).length === 0 ||
        (!result.doi &&
          !result.arxivId &&
          !result.isbn &&
          (!result.title || result.title === 'Uploaded Document'));

      if (
        needsDocumentFallback &&
        this.extractionFacade?.extractDocumentFromBuffer
      ) {
        try {
          result = await this.mergeFallbackDocumentMetadata(fileBuffer, result);
        } catch (_err) {
          // Preserve partial metadata from extractTrustedMetadata and allow regex fallback
        }
      }

      if (
        Object.keys(result).length === 0 &&
        this.extractionFacade?.extractMetadataFromBuffer
      ) {
        try {
          result = toExtractedPdfMetadata(
            this.extractionFacade.extractMetadataFromBuffer(fileBuffer),
          );
        } catch (_err) {
          // Non-fatal fallback to empty metadata object
          result = {};
        }
      }

      if (Object.keys(result).length > 0) {
        if (this.contentHashCache.size >= PDF_CONTENT_CACHE_MAX_ENTRIES) {
          const oldestKey = this.contentHashCache.keys().next().value;
          if (oldestKey) this.contentHashCache.delete(oldestKey);
        }
        this.contentHashCache.set(contentHash, {
          metadata: this.cloneMetadata(result),
          expiresAt: Date.now() + PDF_CONTENT_CACHE_TTL_MS,
        });
      }

      return result;
    })();

    this.inFlightExtractions.set(contentHash, task);
    try {
      const resolved = await task;
      return this.cloneMetadata(resolved);
    } finally {
      this.inFlightExtractions.delete(contentHash);
    }
  }

  cleanPdfTitle(
    rawTitle?: unknown,
    filename?: string,
    authors?: unknown[],
    creators?: unknown[],
  ): string {
    return cleanPdfTitle(rawTitle, filename, authors, creators);
  }

  async resolve(
    payload: SubmissionPayload & { kind: 'FILE' },
    scopeOrContext?:
      string | { userId?: string; projectId?: string; spaceId?: string },
  ): Promise<MetadataCandidate> {
    const context =
      typeof scopeOrContext === 'string'
        ? {
            spaceId: scopeOrContext,
            projectId:
              scopeOrContext && scopeOrContext !== 'user'
                ? scopeOrContext
                : undefined,
          }
        : {
            spaceId: scopeOrContext?.spaceId,
            userId: scopeOrContext?.userId,
            projectId:
              scopeOrContext?.projectId ??
              (scopeOrContext?.spaceId &&
              scopeOrContext.spaceId !== 'user' &&
              scopeOrContext.spaceId !== scopeOrContext?.userId
                ? scopeOrContext.spaceId
                : undefined),
          };
    let extractedMetadata: ExtractedPdfMetadata = {};
    let fileBuffer: Buffer | undefined;

    if ('extractedMetadata' in payload && isRecord(payload.extractedMetadata)) {
      extractedMetadata = {
        ...extractedMetadata,
        ...toExtractedPdfMetadata(payload.extractedMetadata),
      };
    }

    const filenameWithoutPdf = payload.filename
      ? payload.filename.replace(/\.pdf$/i, '')
      : undefined;
    const rawFilenameDoi = filenameWithoutPdf?.match(
      /10\.\d{4,9}[/_@][-._;()/:A-Za-z0-9]+/,
    )?.[0];
    const filenameDoi = rawFilenameDoi
      ? rawFilenameDoi
          .replace(/^(10\.\d{4,9})[_@]/, '$1/')
          .replace(/[.,;:)\]]+$/, '')
      : undefined;

    const explicitArxivMatch = payload.filename?.match(
      /arxiv[:_.-]*((?:\d{2})(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?)/i,
    )?.[1];
    const bareArxivMatch = !explicitArxivMatch
      ? payload.filename?.match(
          /(?:^|[^0-9])(?!(?:19|20)\d{2}\.)(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?)(?=$|[^0-9])/i,
        )?.[1]
      : undefined;
    const filenameArxivId = explicitArxivMatch || bareArxivMatch;

    const effectiveSpaceId =
      context.spaceId ?? context.projectId ?? context.userId;
    if (payload.fileId && this.filesPort?.verifyBlobOwnership) {
      const owned = await this.filesPort.verifyBlobOwnership({
        fileId: payload.fileId,
        userId: context.userId,
        spaceId: effectiveSpaceId,
      });
      if (!owned) {
        throw new ForbiddenException(
          `Storage blob ${payload.fileId} is not owned by the caller or space`,
        );
      }
    }

    if (
      this.filesPort?.readOwnedFile &&
      this.extractionFacade?.extractDocumentFromBuffer &&
      payload.fileId
    ) {
      try {
        const fileRecord = await this.filesPort.readOwnedFile({
          fileId: payload.fileId,
          userId: context.userId,
          spaceId: effectiveSpaceId,
        });
        if (fileRecord?.buffer) {
          fileBuffer = fileRecord.buffer;
          const bufferExtracted =
            await this.extractBufferMetadataOnce(fileBuffer);
          extractedMetadata = mergeExtractedPdfMetadata(
            extractedMetadata,
            bufferExtracted,
          );
        }
      } catch (caughtError: unknown) {
        if (caughtError instanceof ForbiddenException) {
          throw caughtError;
        }
        this.logger.warn(
          `PDF metadata extraction failed for file ${payload.fileId}: ${caughtError instanceof Error ? caughtError.message : String(caughtError)}`,
        );
      }
    }

    const {
      rawText: _rt,
      creationDate: _cd,
      ...extractedItemMeta
    } = extractedMetadata;

    const contentExtractedTitle = cleanPdfTitle(
      extractedMetadata.title,
      undefined,
      extractedMetadata.authors,
      extractedMetadata.creators,
    );
    const hasExtractedTitle =
      Boolean(contentExtractedTitle) &&
      contentExtractedTitle !== 'Uploaded Document';

    const resolvedTitle = hasExtractedTitle
      ? contentExtractedTitle
      : cleanPdfTitle(
          extractedMetadata.title,
          payload.filename,
          extractedMetadata.authors,
          extractedMetadata.creators,
        );
    const isFilenameTitle = !hasExtractedTitle;

    const hasAuthoritativeId = Boolean(
      extractedMetadata.doi ||
      filenameDoi ||
      extractedMetadata.arxivId ||
      filenameArxivId ||
      extractedMetadata.isbn ||
      extractedMetadata.pmid,
    );

    let inferredItemType: string | undefined;
    let inferredConfidence = 0.75;

    if (!extractedMetadata.itemType) {
      const inferred = inferItemTypeFromPdfSignals({
        title: resolvedTitle,
        notes: extractedMetadata.notes,
        journal: extractedMetadata.journal,
        conferenceName: extractedMetadata.conferenceName,
        bookTitle: extractedMetadata.bookTitle,
        isbn: extractedMetadata.isbn,
        publisher: extractedMetadata.publisher,
        filename: payload.filename,
      });

      if (inferred) {
        inferredItemType = inferred.itemType;
        if (!hasAuthoritativeId) {
          inferredConfidence = 0.75 * inferred.confidence;
        }
      }
    }

    // Zero-guesswork abstract policy:
    // Abstracts must come from authoritative registries, structured authoring XMP metadata,
    // or credible local extraction (matching ExtractionMetadataSynchronizer's high-confidence policy).
    const isUnindexed = !hasAuthoritativeId;
    const rawAbstract =
      typeof extractedMetadata.abstract === 'string'
        ? extractedMetadata.abstract.trim()
        : '';
    const hasCredibleLocalAbstract =
      rawAbstract.length >= 80 &&
      (typeof extractedMetadata.qualityScore === 'number'
        ? extractedMetadata.qualityScore >= 0.6
        : true);
    const resolvedAbstract =
      isUnindexed && !extractedMetadata.xmpFound && !hasCredibleLocalAbstract
        ? undefined
        : rawAbstract || undefined;

    const rawFileMetadata = {
      ...extractedItemMeta,
      doi: extractedMetadata.doi || filenameDoi,
      isbn: extractedMetadata.isbn,
      arxivId: extractedMetadata.arxivId || filenameArxivId,
      pmid: extractedMetadata.pmid,
      title: resolvedTitle,
      itemType: inferredItemType ?? extractedMetadata.itemType,
      authors: extractedMetadata.authors?.length
        ? extractedMetadata.authors
        : undefined,
      creators: extractedMetadata.creators?.length
        ? extractedMetadata.creators
        : undefined,
      year: extractedMetadata.year || undefined,
      publicationDate:
        extractedMetadata.publicationDate ||
        (extractedMetadata.year ? String(extractedMetadata.year) : undefined),
      abstract: resolvedAbstract,
      publisher: extractedMetadata.publisher,
      publicationTitle:
        extractedMetadata.publicationTitle || extractedMetadata.journal,
      journal: extractedMetadata.journal,
      pages: extractedMetadata.pages || undefined,
      tags: extractedMetadata.tags || extractedMetadata.keywords,
      fileId: payload.fileId,
      filename: payload.filename,
      referenceCount: extractedMetadata.referenceCount,
      citationCount: extractedMetadata.citationCount,
      notes: Array.isArray(extractedMetadata.notes)
        ? extractedMetadata.notes.map((n) => ({
            content: typeof n === 'string' ? n : n.content || '',
            source: 'pdf_extractor',
          }))
        : undefined,
      extraFields: {
        ...(extractedMetadata.extraFields || {}),
        ...(isUnindexed ? { isUnindexed: true } : {}),
        ...(isFilenameTitle ? { isFilenameTitle: true } : {}),
        ...(extractedMetadata.numberOfPages
          ? {
              numberOfPages: extractedMetadata.numberOfPages,
              numPages: extractedMetadata.numberOfPages,
            }
          : {}),
        ...(extractedMetadata.isSelfSufficient !== undefined
          ? {
              isSelfSufficient: extractedMetadata.isSelfSufficient,
              qualityScore: extractedMetadata.qualityScore,
              engineUsed: extractedMetadata.engineUsed,
            }
          : {}),
      },
      isSelfSufficient: extractedMetadata.isSelfSufficient,
      qualityScore: extractedMetadata.qualityScore,
      engineUsed: extractedMetadata.engineUsed,
    };

    const isSelfSufficient = extractedMetadata.isSelfSufficient === true;
    const candidateSourceName = isSelfSufficient ? 'TrustedPaper' : 'StagedPdf';

    const candidateConfidence = isSelfSufficient
      ? extractedMetadata.qualityScore || 0.85
      : extractedMetadata.doi || filenameDoi
        ? 0.9
        : extractedMetadata.arxivId || filenameArxivId
          ? 0.88
          : extractedMetadata.isbn
            ? 0.85
            : inferredConfidence;

    const fieldOverrides = isFilenameTitle
      ? {
          title: {
            path: 'title',
            value: resolvedTitle,
            normalizedValue: resolvedTitle,
            confidence: 0.25,
            sourceProvider: 'StagedPdf',
            retrievedAt: new Date().toISOString(),
          },
        }
      : undefined;

    return createCandidate({
      sourceKind: 'FILE',
      sourceName: candidateSourceName,
      sourceRecordId: payload.fileId,
      rawMetadata: rawFileMetadata,
      confidenceScore: candidateConfidence,
      fieldOverrides,
      normalizer: this.normalizer,
    });
  }
}

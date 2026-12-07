import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { IngestionRepository } from '@/modules/library/ingestion/repositories/ingestion.repository';
import { RetractionScannerProvider } from '@/modules/library/ingestion/providers/retraction-scanner.provider';
import {
  CATALOG_FACADE,
  ICatalogFacade,
  EXTRACTION_FACADE,
  IExtractionFacade,
  formatAttachmentFilename,
  DEFAULT_RENAME_PATTERN,
  RenamerItemMetadata,
  isPlaceholderItemTitle,
} from '@/modules/library/core';
import { getFileContentPath } from '@/modules/files/types/files.type';
import { IngestionStatus } from '@prisma/client';
import { toInputJsonValue } from '@/modules/library/ingestion/repositories/retraction.repository';
import {
  getNumberField,
  getStringField,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import { IngestionSubmissionEnvelope } from '@/modules/library/ingestion/types/ingestion.types';
import {
  DuplicateMatchResult,
  ReconciliationDecision,
} from '@/modules/library/ingestion/types/metadata.types';
import { IngestionRunAggregate } from '@/modules/library/ingestion/domain/ingestion-run.domain';
import {
  buildEnrichmentPatch,
  materializeDeduplicatedNotes,
} from '@/modules/library/ingestion/domain/enrichment-patch.mapper';
import { UrlMetadataScraperService } from './url-metadata-scraper.service';

export { materializeDeduplicatedNotes };

const CLIENT_RESOLVED_KEY = '_clientResolved';

function toRenamerContributors(
  raw: unknown[],
): RenamerItemMetadata['contributors'] {
  const out: NonNullable<RenamerItemMetadata['contributors']> = [];
  for (const c of raw) {
    if (!isRecord(c)) continue;
    out.push({
      firstName:
        typeof c.firstName === 'string' || c.firstName === null
          ? c.firstName
          : undefined,
      lastName:
        typeof c.lastName === 'string' || c.lastName === null
          ? c.lastName
          : undefined,
      fullName:
        typeof c.fullName === 'string' || c.fullName === null
          ? c.fullName
          : undefined,
      name: typeof c.name === 'string' || c.name === null ? c.name : undefined,
      role: typeof c.role === 'string' || c.role === null ? c.role : undefined,
      creatorType:
        typeof c.creatorType === 'string' || c.creatorType === null
          ? c.creatorType
          : undefined,
      orderIndex:
        typeof c.orderIndex === 'number' || c.orderIndex === null
          ? c.orderIndex
          : undefined,
    });
  }
  return out;
}

@Injectable()
export class PipelineSideEffectsService {
  private readonly logger = new Logger(PipelineSideEffectsService.name);

  constructor(
    private readonly repo: IngestionRepository,
    @Optional()
    @Inject(CATALOG_FACADE)
    private readonly catalogFacade?: ICatalogFacade,
    @Optional()
    @Inject(EXTRACTION_FACADE)
    private readonly extractionFacade?: IExtractionFacade,
    @Optional()
    private readonly retractionScanner?: RetractionScannerProvider,
    @Optional()
    private readonly urlScraper?: UrlMetadataScraperService,
  ) {}

  async assignItemToCollection(
    userId: string,
    collectionId: string,
    itemId: string,
    projectId?: string,
  ): Promise<void> {
    if (!this.catalogFacade?.assignItemsToCollection) return;
    try {
      await this.catalogFacade.assignItemsToCollection(
        userId,
        collectionId,
        [itemId],
        projectId,
      );
    } catch (err: unknown) {
      this.logger.debug(
        `Could not assign duplicate item ${itemId} to collection ${collectionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async scanRetraction(
    proposedItem?: Record<string, unknown>,
    options?: { localOnly?: boolean },
  ): Promise<void> {
    if (!this.retractionScanner || !proposedItem) return;
    if (proposedItem.isRetracted === true && proposedItem.retractionDetails) {
      return;
    }
    try {
      const doi =
        typeof proposedItem.doi === 'string' ? proposedItem.doi : undefined;
      const pmid =
        typeof proposedItem.pmid === 'string' ? proposedItem.pmid : undefined;

      const res = await this.retractionScanner.lookup(doi, pmid, {
        localOnly: options?.localOnly ?? true,
      });

      if (res.status === 'retracted' && res.details) {
        const isActuallyRetracted =
          res.details.nature === 'retraction' ||
          res.details.nature === 'Retraction' ||
          res.details.nature === 'manual';
        proposedItem.isRetracted = isActuallyRetracted;
        proposedItem.retractionNature = res.details.nature;
        proposedItem.retractionDetails = res.details;
        proposedItem.retractionCheckedAt = new Date().toISOString();
        const titleStr =
          typeof proposedItem.title === 'string' ||
          typeof proposedItem.title === 'number'
            ? String(proposedItem.title)
            : '';
        if (isActuallyRetracted) {
          this.logger.warn(
            `[RETRACTION_INGESTION_GUARD] Flagged imported item "${titleStr}" as ${res.details.nature}`,
          );
        } else {
          this.logger.debug(
            `[RETRACTION_INGESTION_GUARD] Item "${titleStr}" recorded update notice: ${res.details.nature}`,
          );
        }
      } else if (proposedItem.isRetracted === true) {
        // Preserve upstream provider retraction flag (e.g. OpenAlex is_retracted=true or CrossRef CrossMark update-to)
        // when the 0-day retraction is not yet in the local Retraction Watch CSV dump.
        proposedItem.retractionNature =
          proposedItem.retractionNature || 'retraction';
        proposedItem.retractionDetails = proposedItem.retractionDetails || {
          nature: 'retraction',
          reason:
            'Retracted according to authoritative publisher / OpenAlex registry',
          source: 'openalex',
        };
        proposedItem.retractionCheckedAt = new Date().toISOString();
      } else if (res.status === 'clean') {
        proposedItem.isRetracted = false;
        proposedItem.retractionCheckedAt = new Date().toISOString();
      }
    } catch (scanErr: unknown) {
      const msg = scanErr instanceof Error ? scanErr.message : String(scanErr);
      this.logger.warn(`Retraction check during ingestion skipped: ${msg}`);
    }
  }

  async attachFile(
    userId: string,
    projectId: string | undefined,
    itemId: string,
    fileId?: string,
    filename?: string,
    size?: number,
    parentMetadata?: Record<string, unknown> | null,
    options?: { rethrowOnError?: boolean },
  ): Promise<void> {
    if (!fileId || !this.extractionFacade?.createAttachment) return;
    if (parentMetadata) {
      const existingAttachments = Array.isArray(parentMetadata.attachments)
        ? parentMetadata.attachments
        : [];
      const alreadyHasFile = existingAttachments.some((att: unknown) => {
        if (!isRecord(att)) return false;
        const attFileId = getStringField(att, 'fileId');
        const attUrl = getStringField(att, 'url');
        const attSize = getNumberField(att, 'size');
        const attText = getStringField(att, 'extractedText');
        return (
          (attFileId === fileId ||
            (typeof attUrl === 'string' && attUrl.includes(fileId))) &&
          (attSize === undefined || attSize > 0 || Boolean(attText))
        );
      });
      if (alreadyHasFile) {
        return;
      }
    }
    try {
      const fallbackFilename = filename || 'document.pdf';
      let resolvedFilename = fallbackFilename;

      if (parentMetadata) {
        const rawTitle =
          typeof parentMetadata.title === 'string'
            ? parentMetadata.title.trim()
            : '';
        const isGenericTitle =
          isPlaceholderItemTitle(rawTitle) ||
          (isRecord(parentMetadata.extraFields) &&
            parentMetadata.extraFields.isFilenameTitle === true);

        if (!isGenericTitle) {
          const rawContributors = Array.isArray(parentMetadata.contributors)
            ? parentMetadata.contributors
            : Array.isArray(parentMetadata.creators)
              ? parentMetadata.creators
              : Array.isArray(parentMetadata.authors)
                ? parentMetadata.authors.map((a, idx) =>
                    typeof a === 'string'
                      ? { fullName: a, name: a, orderIndex: idx }
                      : a,
                  )
                : [];

          const renamerInput: RenamerItemMetadata = {
            title: rawTitle,
            shortTitle:
              typeof parentMetadata.shortTitle === 'string'
                ? parentMetadata.shortTitle
                : undefined,
            year:
              typeof parentMetadata.year === 'number'
                ? parentMetadata.year
                : undefined,
            publicationDate:
              typeof parentMetadata.publicationDate === 'string'
                ? parentMetadata.publicationDate
                : undefined,
            publicationTitle:
              typeof parentMetadata.publicationTitle === 'string'
                ? parentMetadata.publicationTitle
                : typeof parentMetadata.journal === 'string'
                  ? parentMetadata.journal
                  : undefined,
            journalAbbr:
              typeof parentMetadata.journalAbbr === 'string'
                ? parentMetadata.journalAbbr
                : undefined,
            publisher:
              typeof parentMetadata.publisher === 'string'
                ? parentMetadata.publisher
                : undefined,
            citationKey:
              typeof parentMetadata.citationKey === 'string'
                ? parentMetadata.citationKey
                : undefined,
            itemType:
              typeof parentMetadata.itemType === 'string'
                ? parentMetadata.itemType
                : undefined,
            doi:
              typeof parentMetadata.doi === 'string'
                ? parentMetadata.doi
                : undefined,
            contributors: toRenamerContributors(rawContributors),
          };

          const formatted = formatAttachmentFilename(
            DEFAULT_RENAME_PATTERN,
            renamerInput,
            fallbackFilename,
          );
          if (formatted && formatted.trim().length > 4) {
            resolvedFilename = formatted;
          }
        }
      }

      await this.extractionFacade.createAttachment(
        {
          itemId,
          fileId,
          filename: resolvedFilename,
          url: getFileContentPath(fileId),
          mimeType: 'application/pdf',
          size: size || 0,
          userId,
        },
        projectId,
      );
      this.logger.log(
        `[ATTACHMENT] Attached file ${fileId} ("${resolvedFilename}") to item ${itemId}`,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `[ATTACHMENT] Failed to attach file ${fileId} to item ${itemId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (options?.rethrowOnError) {
        throw err;
      }
    }
  }

  /**
   * Automatically downloads & attaches Open-Access PDFs and captures Web Snapshots
   * during URL or Identifier ingestion (Zotero 7 Connector parity).
   */
  async autoCaptureWebAssets(params: {
    userId: string;
    projectId?: string;
    itemId: string;
    payloadKind: string;
    sourceUrl?: string;
    proposedItem?: Record<string, unknown>;
    existingFileId?: string;
    overrides?: Record<string, unknown>;
  }): Promise<{ attachedPdfFileId?: string; capturedSnapshot: boolean }> {
    const {
      userId,
      projectId,
      itemId,
      sourceUrl,
      proposedItem,
      existingFileId,
      overrides,
    } = params;

    let attachedPdfFileId = existingFileId;
    let capturedSnapshot = false;

    const shouldAttachOaPdf =
      overrides?.[CLIENT_RESOLVED_KEY] === true
        ? overrides?.attachOaPdf === true
        : overrides?.attachOaPdf !== false;
    const shouldSaveSnapshot = overrides?.saveSnapshot !== false;

    // 1. Auto Open-Access PDF Download & Stored Attachment
    if (shouldAttachOaPdf && !attachedPdfFileId && this.urlScraper) {
      const candidateOaUrl =
        (typeof proposedItem?.openAccessPdfUrl === 'string' &&
          proposedItem.openAccessPdfUrl.trim()) ||
        (typeof proposedItem?.pdfUrl === 'string' &&
          proposedItem.pdfUrl.trim()) ||
        (typeof proposedItem?.fileUrl === 'string' &&
          /^https?:\/\//i.test(proposedItem.fileUrl.trim()) &&
          proposedItem.fileUrl.trim()) ||
        '';

      if (candidateOaUrl && /^https?:\/\//i.test(candidateOaUrl)) {
        try {
          const scraped = await this.urlScraper.scrape(candidateOaUrl, {
            spaceId: projectId || userId,
            userId,
          });
          if (scraped?.isPdf && scraped.fileId) {
            attachedPdfFileId = scraped.fileId;
            await this.attachFile(
              userId,
              projectId,
              itemId,
              scraped.fileId,
              scraped.filename || 'document.pdf',
              scraped.fileBuffer?.length || 0,
              proposedItem,
            );
            this.logger.log(
              `[AUTO_OA_PDF] Downloaded & attached Open Access PDF (${scraped.fileId}) from ${candidateOaUrl} to item ${itemId}`,
            );

            // In-house Semantic Extraction: If PDF has extracted keywords not already on proposedItem, synchronize them into item tags
            const existingKeywordsLower = new Set(
              (Array.isArray(proposedItem?.keywords)
                ? proposedItem.keywords
                : Array.isArray(proposedItem?.tags)
                  ? proposedItem.tags
                  : []
              )
                .map((k) =>
                  typeof k === 'string' ? k.trim().toLowerCase() : '',
                )
                .filter(Boolean),
            );
            const hasNewScrapedKeywords =
              Array.isArray(scraped.keywords) &&
              scraped.keywords.some(
                (k) =>
                  typeof k === 'string' &&
                  k.trim() &&
                  !existingKeywordsLower.has(k.trim().toLowerCase()),
              );
            if (
              hasNewScrapedKeywords &&
              Array.isArray(scraped.keywords) &&
              this.catalogFacade?.updateItem
            ) {
              try {
                await this.catalogFacade.updateItem(
                  userId,
                  itemId,
                  { keywords: scraped.keywords },
                  { projectId },
                );
                this.logger.log(
                  `[IN_HOUSE_EXTRACTION] Auto-synced ${scraped.keywords.length} keywords from PDF into item tags for ${itemId}`,
                );
              } catch (kwSyncErr: unknown) {
                this.logger.debug(
                  `[IN_HOUSE_EXTRACTION] Non-fatal keyword sync failed for ${itemId}: ${kwSyncErr instanceof Error ? kwSyncErr.message : String(kwSyncErr)}`,
                );
              }
            }
          }
        } catch (oaErr: unknown) {
          this.logger.debug(
            `[AUTO_OA_PDF] Non-fatal error downloading OA PDF from ${candidateOaUrl}: ${oaErr instanceof Error ? oaErr.message : String(oaErr)}`,
          );
        }
      }
    }

    // 2. Auto Web Snapshot Capture (.html)
    if (shouldSaveSnapshot && this.extractionFacade?.captureWebSnapshot) {
      const itemType =
        typeof proposedItem?.itemType === 'string' ? proposedItem.itemType : '';
      const isWebOrientedType = [
        'webpage',
        'blogPost',
        'forumPost',
        'newspaperArticle',
        'magazineArticle',
        'encyclopediaArticle',
      ].includes(itemType);

      const snapshotTargetUrl =
        (typeof sourceUrl === 'string' &&
          /^https?:\/\//i.test(sourceUrl.trim()) &&
          sourceUrl.trim()) ||
        (typeof proposedItem?.url === 'string' &&
          /^https?:\/\//i.test(proposedItem.url.trim()) &&
          proposedItem.url.trim()) ||
        '';

      const isPdfDirectUrl = /\.pdf(?:$|\?|#)/i.test(snapshotTargetUrl);

      if (
        snapshotTargetUrl &&
        !isPdfDirectUrl &&
        isWebOrientedType &&
        !attachedPdfFileId
      ) {
        try {
          await this.extractionFacade.captureWebSnapshot(
            snapshotTargetUrl,
            itemId,
            userId,
            projectId,
          );
          capturedSnapshot = true;
          this.logger.log(
            `[AUTO_SNAPSHOT] Captured Web Snapshot from ${snapshotTargetUrl} for item ${itemId}`,
          );
        } catch (snapErr: unknown) {
          this.logger.debug(
            `[AUTO_SNAPSHOT] Non-fatal snapshot capture skipped for ${snapshotTargetUrl}: ${snapErr instanceof Error ? snapErr.message : String(snapErr)}`,
          );
        }
      }
    }

    return { attachedPdfFileId, capturedSnapshot };
  }

  async materializeNotes(
    userId: string,
    projectId: string | undefined,
    itemId: string,
    notes?: unknown[],
    createdItem?: Record<string, unknown> | null,
  ): Promise<void> {
    return materializeDeduplicatedNotes({
      catalogFacade: this.catalogFacade,
      userId,
      projectId,
      itemId,
      notes,
      createdItem,
      logger: this.logger,
    });
  }

  /**
   * Unified post-persistence side-effect pipeline executed by both ENRICH_EXISTING
   * and post-COMMIT branches (`attachFile`, `autoCaptureWebAssets`, `materializeNotes`,
   * `assignItemToCollection`).
   */
  async runPostPersistSideEffects(
    itemId: string,
    context: {
      userId: string;
      projectId?: string;
      envelope: IngestionSubmissionEnvelope;
    },
    candidate: Record<string, unknown>,
    options: {
      fileId?: string;
      filename?: string;
      payloadSize?: number;
      existingRecord?: Record<string, unknown> | null;
      assignCollections?: boolean;
      skipNotes?: boolean;
    },
  ): Promise<void> {
    const { userId, projectId, envelope } = context;
    const {
      fileId,
      filename,
      payloadSize,
      existingRecord,
      assignCollections,
      skipNotes,
    } = options;

    const mergedMetadata: Record<string, unknown> = {
      ...(existingRecord || {}),
      ...candidate,
    };

    await this.attachFile(
      userId,
      projectId,
      itemId,
      fileId,
      filename,
      payloadSize,
      mergedMetadata,
      { rethrowOnError: envelope.payload.kind === 'FILE' },
    );

    const existingFileId =
      fileId ||
      (typeof existingRecord?.fileId === 'string'
        ? existingRecord.fileId
        : undefined);

    await this.autoCaptureWebAssets({
      userId,
      projectId,
      itemId,
      payloadKind: envelope.payload.kind,
      sourceUrl:
        envelope.payload.kind === 'URL' ? envelope.payload.url : undefined,
      proposedItem: mergedMetadata,
      existingFileId,
      overrides: envelope.overrides,
    });

    if (!skipNotes) {
      await this.materializeNotes(
        userId,
        projectId,
        itemId,
        Array.isArray(candidate.notes) ? candidate.notes : undefined,
        existingRecord,
      );
    }

    if (assignCollections && envelope.collectionIds?.length) {
      const uniqueColIds = Array.from(
        new Set(envelope.collectionIds.filter(Boolean)),
      );
      await Promise.all(
        uniqueColIds.map((colId) =>
          this.assignItemToCollection(userId, colId, itemId, projectId),
        ),
      );
    }
  }

  async handleBlockedSubmission(params: {
    spaceId: string;
    runId: string;
    envelope: IngestionSubmissionEnvelope;
    decision: ReconciliationDecision;
    aggregate: IngestionRunAggregate;
    sourceLabel?: string;
  }): Promise<void> {
    const { spaceId, runId, decision, aggregate, sourceLabel } = params;
    const rawWafKind = decision.proposedItem?.extraFields?.wafKind;
    const wafKind =
      (typeof rawWafKind === 'string' && rawWafKind) ||
      'WAF_CLOUDFLARE_TURNSTILE';
    const blockedSourceLabel =
      sourceLabel || decision.proposedItem?.url || 'Document';

    await this.repo.updateRunStatus(spaceId, runId, IngestionStatus.COMPLETED, {
      completedAt: new Date(),
      executionLog: toInputJsonValue({
        total: 1,
        processed: 1,
        succeeded: 0,
        duplicates: 0,
        failed: 0,
        percentage: 100,
        status: 'BLOCKED',
        ingestionStatus: 'BLOCKED',
        wafKind,
        promptUploadPdf: true,
        currentTitle: blockedSourceLabel,
        message:
          'Website is protected by WAF / Cloudflare Turnstile. Please upload the PDF file directly.',
        items: [
          {
            title: blockedSourceLabel,
            status: 'BLOCKED',
            error:
              'Website is protected by WAF / Cloudflare Turnstile. Please upload the PDF file directly.',
          },
        ],
      }),
    });

    aggregate.recordProgress(0, 1);
    aggregate.complete();
  }

  /**
   * Enriches an existing item upon an EXACT duplicate match (local retraction scan + additive field patch).
   */
  async enrichExistingMatchedItem(params: {
    userId: string;
    projectId?: string;
    targetItemId: string;
    candidateItem?: Record<string, unknown>;
  }): Promise<{
    existingRecord?: Record<string, unknown> | null;
    patchedFields: string[];
  }> {
    const { userId, projectId, targetItemId, candidateItem } = params;
    await this.scanRetraction(candidateItem, { localOnly: true });
    if (!this.catalogFacade?.getItem) return { patchedFields: [] };

    const existing = await this.catalogFacade.getItem(
      userId,
      targetItemId,
      projectId,
    );
    const existingRecord: Record<string, unknown> | null | undefined = existing
      ? { ...existing }
      : existing;
    const enrichPatch = buildEnrichmentPatch(
      existingRecord,
      candidateItem || {},
    );
    const patchedFields = Object.keys(enrichPatch);

    if (patchedFields.length > 0 && this.catalogFacade.updateItem) {
      await this.catalogFacade.updateItem(userId, targetItemId, enrichPatch, {
        projectId,
      });
      this.logger.log(
        `[EXACT_MERGE] Enriched item ${targetItemId} with ${patchedFields.join(', ')}`,
      );
    } else {
      this.logger.log(
        `[EXACT_MERGE] Item ${targetItemId} already fully populated — no patch needed`,
      );
    }
    return { existingRecord, patchedFields };
  }

  /**
   * Unified workflow for "Duplicate Item Match -> Enrich Metadata -> Link Attachment -> Emit Side Effects"
   * shared across single-item (`PipelineService`) and multi-record batch (`PipelineBatchExecutor`) ingestion flows.
   */
  async enrichAndLinkDuplicateItem(params: {
    userId: string;
    projectId?: string;
    targetItemId: string;
    candidateItem?: Record<string, unknown>;
    envelope: IngestionSubmissionEnvelope;
    fileId?: string;
    filename?: string;
    payloadSize?: number;
    mode?: 'single' | 'batch';
  }): Promise<{
    existingRecord?: Record<string, unknown> | null;
    patchedFields: string[];
  }> {
    const {
      userId,
      projectId,
      targetItemId,
      candidateItem = {},
      envelope,
      fileId,
      filename,
      payloadSize,
      mode = 'single',
    } = params;
    let existingRecord: Record<string, unknown> | null | undefined;
    let patchedFields: string[] = [];

    if (mode === 'batch') {
      try {
        const res = await this.enrichExistingMatchedItem({
          userId,
          projectId,
          targetItemId,
          candidateItem,
        });
        existingRecord = res.existingRecord;
        patchedFields = res.patchedFields;
        await this.materializeNotes(
          userId,
          projectId,
          targetItemId,
          Array.isArray(candidateItem?.notes) ? candidateItem.notes : undefined,
          existingRecord,
        );
      } catch (enrichErr: unknown) {
        this.logger.warn(
          `Additive enrichment on duplicate item ${targetItemId} failed: ${enrichErr instanceof Error ? enrichErr.message : String(enrichErr)}`,
        );
      }
      if (envelope.collectionIds && envelope.collectionIds.length > 0) {
        await Promise.all(
          envelope.collectionIds.map((colId) =>
            this.assignItemToCollection(userId, colId, targetItemId, projectId),
          ),
        );
      }
      return { existingRecord, patchedFields };
    }

    const res = await this.enrichExistingMatchedItem({
      userId,
      projectId,
      targetItemId,
      candidateItem,
    });
    existingRecord = res.existingRecord;
    patchedFields = res.patchedFields;
    if (this.catalogFacade?.getItem) {
      await this.runPostPersistSideEffects(
        targetItemId,
        { userId, projectId, envelope },
        candidateItem,
        {
          fileId,
          filename,
          payloadSize,
          existingRecord,
          assignCollections: true,
        },
      );
    }
    return { existingRecord, patchedFields };
  }

  /**
   * Records a non-blocking human-in-the-loop review case when a PROBABLE fuzzy match is detected.
   */
  async recordProbableMatchReviewCase(params: {
    scope: { userId: string; projectId?: string };
    runId: string;
    matchResult?: DuplicateMatchResult;
    proposedMetadata?: Record<string, unknown>;
    createdItemId?: string;
  }): Promise<void> {
    const { scope, runId, matchResult, proposedMetadata, createdItemId } =
      params;
    if (matchResult?.matchType !== 'PROBABLE' || !matchResult.targetItemId)
      return;

    await this.repo
      .createReviewCase(scope, runId, {
        targetItemId: matchResult.targetItemId,
        reason: `Probable match with existing item "${matchResult.targetItemTitle}"`,
        evidence: toInputJsonValue({
          matchReason: matchResult.matchReason,
          confidence: matchResult.confidence,
          details: matchResult.evidence,
          ...(createdItemId ? { createdItemId } : {}),
        }),
        options: toInputJsonValue({
          proposedMetadata: proposedMetadata || {},
        }),
        assignedToId: scope.userId,
      })
      .catch((rcErr: unknown) => {
        this.logger.warn(
          `Failed to create review case for run ${runId}: ${rcErr instanceof Error ? rcErr.message : String(rcErr)}`,
        );
      });
  }
}

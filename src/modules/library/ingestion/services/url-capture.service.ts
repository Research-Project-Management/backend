import { DuplicateDetectorService } from './duplicate-detector.service';
import { RetractionScannerProvider } from '../providers/retraction-scanner.provider';
import { PipelineSideEffectsService } from './pipeline-side-effects.service';
import {
  Injectable,
  Logger,
  Optional,
  Inject,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { IngestionRepository } from '@/modules/library/ingestion/repositories/ingestion.repository';
import { toInputJsonValue } from '@/modules/library/ingestion/repositories/retraction.repository';
import { SubsystemUnavailableException } from '@/modules/library/core/errors/domain.exception';
import {
  UrlCaptureProvider,
  CapturedItemMetadata,
} from '@/modules/library/ingestion/providers/url-capture.provider';
import { ConfirmCapturedUrlDto } from '@/modules/library/ingestion/dto/ingestion.dto';
import {
  CATALOG_FACADE,
  ICatalogFacade,
  EXTRACTION_FACADE,
  IExtractionFacade,
  ItemDetail,
  CreateItemData,
  harmonizeBibliographicFields,
  mergeCanonicalCreators,
  SsrfGuardService,
  ItemProvenancePolicy,
  isPlaceholderItemTitle,
  UNIT_OF_WORK,
  IUnitOfWork,
} from '@/modules/library/core';
import { calculateTitleSimilarity } from '@/modules/library/ingestion/domain/deduplication.domain';
import { buildEnrichmentPatch } from '@/modules/library/ingestion/domain/enrichment-patch.mapper';
import { toItemData } from '@/modules/library/ingestion/stages/commit.stage';
import { ParsedFeed } from '@/modules/library/ingestion/parsers/rss-atom-feed.parser';
import {
  getNumberField,
  getStringField,
  isRecord,
  toSafeString,
  toStringArray,
} from '@/modules/library/core/domain/type-guards.domain';
import { createHash, randomUUID } from 'crypto';
import { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';
import { FeedRetrievalService } from './feed-retrieval.service';
import { FeedsRepository } from '@/modules/library/ingestion/repositories/feeds.repository';

@Injectable()
export class UrlCaptureService {
  private readonly logger = new Logger(UrlCaptureService.name);

  constructor(
    private readonly repo: IngestionRepository,
    @Optional() private readonly urlCaptureProvider?: UrlCaptureProvider,
    @Optional() @Inject(UNIT_OF_WORK) private readonly libraryTx?: IUnitOfWork,
    @Optional()
    @Inject(CATALOG_FACADE)
    private readonly catalogFacade?: ICatalogFacade,
    @Optional()
    @Inject(EXTRACTION_FACADE)
    private readonly extractionFacade?: IExtractionFacade,
    @Optional() private readonly ssrfGuard?: SsrfGuardService,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional() private readonly feedsRepo?: FeedsRepository,
    @Optional() feedRetrieval?: FeedRetrievalService,
    @Optional() private readonly duplicateDetector?: DuplicateDetectorService,
    @Optional() private readonly retractionScanner?: RetractionScannerProvider,
    @Optional() sideEffects?: PipelineSideEffectsService,
  ) {
    this.feedRetrieval =
      feedRetrieval ?? new FeedRetrievalService(this.feedsRepo, ssrfGuard);
    this.sideEffects =
      sideEffects ??
      new PipelineSideEffectsService(
        this.repo,
        this.catalogFacade,
        this.extractionFacade,
        this.retractionScanner,
      );
  }

  private readonly feedRetrieval: FeedRetrievalService;
  private readonly sideEffects: PipelineSideEffectsService;

  /**
   * Resilient Academic RSS / Atom Feed Fetcher.
   * Delegates to FeedRetrievalService.
   */
  async fetchAcademicFeed(
    feedUrl: string,
    forceRefresh = false,
    userId?: string,
  ): Promise<ParsedFeed> {
    return this.feedRetrieval.fetchAcademicFeed(feedUrl, forceRefresh, userId);
  }

  /**
   * Captures metadata from a URL and creates a temporary preview record with a cryptographic token.
   */
  async captureUrl(
    url: string,
    contextOrSpaceId:
      | string
      | {
          spaceId?: string;
          projectId?: string;
          userId?: string;
        },
  ): Promise<CapturedItemMetadata> {
    const spaceId =
      typeof contextOrSpaceId === 'string'
        ? contextOrSpaceId
        : contextOrSpaceId.spaceId || contextOrSpaceId.projectId || '';
    const userId =
      typeof contextOrSpaceId === 'object'
        ? contextOrSpaceId.userId
        : undefined;
    const projectId =
      typeof contextOrSpaceId === 'object'
        ? contextOrSpaceId.projectId ||
          (contextOrSpaceId.spaceId &&
          contextOrSpaceId.spaceId !== contextOrSpaceId.userId
            ? contextOrSpaceId.spaceId
            : undefined)
        : spaceId && spaceId !== userId
          ? spaceId
          : undefined;
    const effectiveSpaceId = projectId || spaceId || userId || 'unassigned';

    if (!this.urlCaptureProvider?.captureFromUrl) {
      throw new SubsystemUnavailableException(
        'UrlCaptureProvider is unavailable',
        { provider: 'UrlCaptureProvider' },
      );
    }

    const result = await this.urlCaptureProvider.captureFromUrl(url, {
      spaceId: effectiveSpaceId,
      projectId,
      userId,
    });

    const effectiveToken = result.previewToken || randomUUID();
    const { previewToken: _discard, ...metaWithoutToken } = result;
    const tokenHash = createHash('sha256').update(effectiveToken).digest('hex');
    const metadataDigest = this.urlCaptureProvider.calculateMetadataDigest
      ? this.urlCaptureProvider.calculateMetadataDigest(metaWithoutToken)
      : '';

    const boundCanonicalMetadata = {
      ...metaWithoutToken,
      userId: userId || effectiveSpaceId,
      ...(projectId ? { projectId } : {}),
      spaceId: effectiveSpaceId,
    };

    await this.repo.createCapturePreview({
      sourceUrl: result.url || url,
      spaceId: projectId || userId || effectiveSpaceId,
      createdById: userId || effectiveSpaceId,
      canonicalMetadata: toInputJsonValue(boundCanonicalMetadata),
      metadataDigest,
      tokenHash,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    return {
      ...result,
      previewToken: effectiveToken,
    };
  }

  /**
   * Confirms a previously captured URL by validating its token, claiming it atomically,
   * and committing an Item to the library.
   */
  async confirmCapturedUrl(
    spaceId: string | undefined,
    userId: string,
    dto: ConfirmCapturedUrlDto,
  ): Promise<ItemDetail> {
    const targetUserId = userId || spaceId || '';
    const projectId = spaceId && spaceId !== targetUserId ? spaceId : undefined;
    if (!dto?.previewToken) {
      throw new BadRequestException('previewToken is required');
    }

    const tokenHash = createHash('sha256')
      .update(dto.previewToken)
      .digest('hex');

    const preview = await this.repo.findCapturePreviewByTokenHash(tokenHash);

    if (!preview) {
      throw new BadRequestException('Invalid or expired capture preview token');
    }

    const previewRec: Record<string, unknown> = { ...preview };
    const previewUserId =
      getStringField(previewRec, 'userId') ?? preview.createdById;
    if (previewUserId && previewUserId !== targetUserId) {
      throw new ForbiddenException('Access denied to capture preview');
    }

    const rawCanonical = isRecord(preview.canonicalMetadata)
      ? preview.canonicalMetadata
      : {};
    const boundUserId = getStringField(rawCanonical, 'userId');
    if (boundUserId && boundUserId !== targetUserId) {
      throw new ForbiddenException('Access denied to capture preview');
    }
    const boundProjectId =
      getStringField(previewRec, 'projectId') ||
      (preview.spaceId && preview.spaceId !== preview.createdById
        ? preview.spaceId
        : undefined) ||
      getStringField(rawCanonical, 'projectId');
    if (boundProjectId && projectId && boundProjectId !== projectId) {
      throw new ForbiddenException(
        'Capture preview project scope does not match confirmation project scope',
      );
    }
    if (boundProjectId && !projectId) {
      throw new ForbiddenException(
        'Capture preview is bound to a project scope and cannot be confirmed without matching projectId',
      );
    }

    if (preview.claimedAt) {
      throw new ConflictException('Capture preview has already been confirmed');
    }

    if (
      preview.expiresAt &&
      new Date(preview.expiresAt).getTime() < Date.now()
    ) {
      throw new BadRequestException('Capture preview token has expired');
    }

    if (this.urlCaptureProvider?.verifyPreviewToken) {
      const canonicalCreators = Array.isArray(rawCanonical.creators)
        ? rawCanonical.creators.filter(isRecord).map((c) => ({
            firstName: getStringField(c, 'firstName'),
            lastName: getStringField(c, 'lastName') || '',
            creatorType: getStringField(c, 'creatorType'),
          }))
        : undefined;
      const canonicalMeta = {
        url: getStringField(rawCanonical, 'url'),
        title: getStringField(rawCanonical, 'title') || '',
        doi: getStringField(rawCanonical, 'doi'),
        year: getNumberField(rawCanonical, 'year'),
        publicationTitle: getStringField(rawCanonical, 'publicationTitle'),
        abstract: getStringField(rawCanonical, 'abstract'),
        itemType: getStringField(rawCanonical, 'itemType'),
        creators: canonicalCreators,
        tags: Array.isArray(rawCanonical.tags)
          ? toStringArray(rawCanonical.tags)
          : undefined,
        keywords: Array.isArray(rawCanonical.keywords)
          ? toStringArray(rawCanonical.keywords)
          : undefined,
      };
      const verifyRes = this.urlCaptureProvider.verifyPreviewToken(
        canonicalMeta,
        dto.previewToken,
        {
          spaceId:
            boundProjectId ||
            projectId ||
            getStringField(rawCanonical, 'spaceId') ||
            spaceId ||
            targetUserId ||
            'unassigned',
          userId: targetUserId,
          projectId: boundProjectId || projectId,
        },
      );
      if (!verifyRes.valid) {
        if (verifyRes.reason === 'token_expired') {
          throw new BadRequestException('Capture preview token has expired');
        }
        throw new BadRequestException(
          `Token verification failed: ${verifyRes.reason}`,
        );
      }
    }

    const claimedCount = await this.repo.claimCapturePreview(tokenHash);

    if (!claimedCount || claimedCount === 0) {
      throw new ConflictException(
        'Capture preview has already been confirmed or claimed',
      );
    }

    try {
      const canonical = isRecord(preview.canonicalMetadata)
        ? preview.canonicalMetadata
        : {};
      const itemType =
        dto.itemType || getStringField(canonical, 'itemType') || 'webpage';

      const hasDtoCreators =
        Array.isArray(dto.creators) && dto.creators.length > 0;
      const asArray = (val: unknown): unknown[] | undefined =>
        !hasDtoCreators && Array.isArray(val) ? val : undefined;
      let authors = hasDtoCreators
        ? undefined
        : Array.isArray(canonical.authors)
          ? toStringArray(canonical.authors)
          : undefined;
      const normalizedCreators = mergeCanonicalCreators({
        creators: hasDtoCreators ? dto.creators : asArray(canonical.creators),
        contributors: asArray(canonical.contributors),
        authors: asArray(canonical.authors),
        editors: asArray(canonical.editors),
        itemType,
      });

      if (!authors && normalizedCreators && normalizedCreators.length > 0) {
        authors = normalizedCreators.map((c) =>
          c.lastName && c.firstName
            ? `${c.lastName}, ${c.firstName}`
            : c.fullName || c.lastName || c.firstName || 'Unknown',
        );
      }

      const canonicalExtraFields = isRecord(canonical.extraFields)
        ? { ...canonical.extraFields }
        : {};

      const reservedPreviewKeys = new Set([
        'previewToken',
        'spaceId',
        'userId',
        'projectId',
        'collectionId',
        'uploadedById',
        'extraFields',
      ]);
      const passthroughFields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(canonical)) {
        if (
          !reservedPreviewKeys.has(k) &&
          v !== undefined &&
          v !== null &&
          v !== ''
        ) {
          passthroughFields[k] = v;
        }
      }

      const baselineHarmonized = harmonizeBibliographicFields<
        Record<string, unknown>
      >(
        {
          ...canonicalExtraFields,
          ...passthroughFields,
          itemType,
          extraFields: canonicalExtraFields,
        },
        { itemType, syncExtraFields: false },
      );

      const userOverriddenRecord: Record<string, unknown> = {};
      for (const dtoField of [
        'title',
        'abstract',
        'doi',
        'year',
        'publicationTitle',
      ] as const) {
        const dtoVal = dto[dtoField];
        const baselineVal =
          baselineHarmonized[dtoField] ??
          canonical[dtoField] ??
          canonicalExtraFields[dtoField];
        if (
          dtoVal !== undefined &&
          dtoVal !== null &&
          dtoVal !== '' &&
          String(dtoVal).trim() !== toSafeString(baselineVal).trim()
        ) {
          userOverriddenRecord[dtoField] = dtoVal;
        }
      }
      if (Object.keys(userOverriddenRecord).length > 0) {
        ItemProvenancePolicy.applyManualEditLocks({
          existingMeta: canonicalExtraFields,
          dataRecord: userOverriddenRecord,
          updatedMetadata: canonicalExtraFields,
        });
      }

      const effectiveTags =
        Array.isArray(dto.tags) && dto.tags.length > 0
          ? dto.tags
          : Array.isArray(canonical.tags)
            ? toStringArray(canonical.tags)
            : Array.isArray(canonical.keywords)
              ? toStringArray(canonical.keywords)
              : [];
      const effectiveCollectionId =
        dto.collectionId ||
        getStringField(canonical, 'collectionId') ||
        undefined;

      const baseItemData = toItemData(
        {
          ...canonicalExtraFields,
          ...passthroughFields,
          ...(dto.title ? { title: dto.title } : {}),
          ...(dto.abstract ? { abstract: dto.abstract } : {}),
          ...(dto.doi ? { doi: dto.doi } : {}),
          ...(dto.year ? { year: dto.year } : {}),
          ...(dto.publicationTitle
            ? { publicationTitle: dto.publicationTitle }
            : {}),
          url: getStringField(passthroughFields, 'url') || preview.sourceUrl,
          itemType,
          authors,
          creators: normalizedCreators,
          tags: effectiveTags,
          keywords: effectiveTags,
          labels: effectiveTags,
          extraFields: canonicalExtraFields,
        },
        {
          userId: targetUserId,
          collectionIds: effectiveCollectionId
            ? [effectiveCollectionId]
            : undefined,
        },
      );

      const canonicalContributors =
        !hasDtoCreators && Array.isArray(canonical.contributors)
          ? mergeCanonicalCreators({
              contributors: canonical.contributors,
              itemType,
            })
          : undefined;

      const itemData: CreateItemData = {
        ...baseItemData,
        title:
          dto.title ||
          (baseItemData.title !== 'Untitled Document'
            ? baseItemData.title
            : undefined) ||
          getStringField(canonical, 'title') ||
          'Untitled',
        authors,
        creators: normalizedCreators,
        contributors:
          canonicalContributors && canonicalContributors.length > 0
            ? canonicalContributors
            : normalizedCreators,
        collectionId: effectiveCollectionId,
        extraFields:
          baseItemData.extraFields &&
          Object.keys(baseItemData.extraFields).length > 0
            ? baseItemData.extraFields
            : undefined,
        uploadedById: targetUserId,
      };

      const scrapedPdfFileId = this.extractPreviewPdfFileId(canonical);
      const scrapedPdfFilename =
        getStringField(canonicalExtraFields, 'filename') ||
        getStringField(canonical, 'filename') ||
        undefined;

      await this.sideEffects.scanRetraction(itemData, { localOnly: true });

      const runPostCommitSideEffects = async (
        targetItem: { id: string },
        isExistingMatch = false,
      ) => {
        if (!targetItem?.id) return;
        const parentMeta: Record<string, unknown> = {
          ...canonical,
          ...itemData,
          ...targetItem,
        };
        if (scrapedPdfFileId) {
          await this.sideEffects.attachFile(
            targetUserId,
            projectId,
            targetItem.id,
            scrapedPdfFileId,
            scrapedPdfFilename,
            0,
            parentMeta,
          );
        }
        if (isExistingMatch && effectiveCollectionId) {
          await this.sideEffects.assignItemToCollection(
            targetUserId,
            effectiveCollectionId,
            targetItem.id,
            projectId,
          );
        }
        void this.sideEffects
          .autoCaptureWebAssets({
            userId: targetUserId,
            projectId,
            itemId: targetItem.id,
            payloadKind: 'URL',
            sourceUrl: itemData.url || preview.sourceUrl,
            proposedItem: parentMeta,
            existingFileId: scrapedPdfFileId,
          })
          .catch(() => {});
      };

      if (this.duplicateDetector?.checkDuplicates) {
        try {
          const itemDataRec: Record<string, unknown> = { ...itemData };
          const match = await this.duplicateDetector.checkDuplicates(
            { userId: targetUserId, projectId },
            {
              doi: itemData.doi,
              title: itemData.title,
              arxivId: getStringField(itemDataRec, 'arxivId'),
              pmid: getStringField(itemDataRec, 'pmid'),
              isbn: getStringField(itemDataRec, 'isbn'),
            },
          );
          if (match?.exactMatch) {
            const existingTitle = match.exactMatch.title?.trim();
            const proposedTitle = itemData.title?.trim();
            const isGeneric = (t?: string) =>
              !t || t.length <= 5 || isPlaceholderItemTitle(t);
            const titlesConflict =
              Boolean(proposedTitle) &&
              Boolean(existingTitle) &&
              !isGeneric(proposedTitle) &&
              !isGeneric(existingTitle) &&
              calculateTitleSimilarity(
                proposedTitle ?? '',
                existingTitle ?? '',
              ) < 0.5;

            if (!titlesConflict) {
              this.logger.warn(
                `URL capture matched existing item ${match.exactMatch.id} (${match.exactMatch.matchReason})`,
              );
              const allowDuplicate = Boolean(dto.allowDuplicate);
              if (!dto.userOverride && !allowDuplicate) {
                throw new ConflictException({
                  message:
                    'An item with this DOI/identifier already exists in your library',
                  existingItemId: match.exactMatch.id,
                  matchReason: match.exactMatch.matchReason,
                });
              }

              if (!allowDuplicate) {
                let enrichedExisting: ItemDetail | undefined;
                if (this.catalogFacade?.getItem) {
                  try {
                    const existing = await this.catalogFacade.getItem(
                      targetUserId,
                      match.exactMatch.id,
                      projectId,
                    );
                    enrichedExisting = existing ?? undefined;
                    if (existing && this.catalogFacade?.updateItem) {
                      const patch = buildEnrichmentPatch(existing, itemData);
                      if (Object.keys(patch).length > 0) {
                        const updated = await this.catalogFacade.updateItem(
                          targetUserId,
                          match.exactMatch.id,
                          patch,
                          { spaceId: projectId },
                        );
                        enrichedExisting = updated ?? existing;
                      }
                    }
                  } catch {
                    // Non-critical additive enrichment on duplicate URL capture
                  }
                }
                if (enrichedExisting) {
                  await runPostCommitSideEffects(enrichedExisting, true);
                  return enrichedExisting;
                }
                const fallbackExisting: ItemDetail = {
                  id: match.exactMatch.id,
                  title: match.exactMatch.title || itemData.title,
                  itemType,
                  version: 1,
                  creators: [],
                  tags: [],
                  collectionIds: [],
                  attachments: [],
                  notes: [],
                  isFavorite: false,
                  readStatus: 'unread',
                  createdAt: new Date(),
                  updatedAt: new Date(),
                };
                await runPostCommitSideEffects(fallbackExisting, true);
                return fallbackExisting;
              }
            }
          }
        } catch (err: unknown) {
          if (err instanceof ConflictException) throw err;
          this.logger.warn(
            `Duplicate check skipped during confirmCapturedUrl: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (!this.catalogFacade?.createItem) {
        throw new SubsystemUnavailableException(
          'catalogFacade is required to confirm captured URL item',
          { gateway: 'catalogFacade' },
        );
      }

      const createdItem = await this.catalogFacade.createItem(
        targetUserId,
        itemData,
        { source: 'url', projectId },
        projectId,
      );

      await runPostCommitSideEffects(createdItem, false);

      return createdItem;
    } catch (err) {
      await this.repo.releaseCapturePreview(tokenHash).catch(() => {});
      throw err;
    }
  }

  private extractPreviewPdfFileId(metaInput: unknown): string | undefined {
    if (!isRecord(metaInput)) return undefined;
    const extra = isRecord(metaInput.extraFields) ? metaInput.extraFields : {};
    const scraped = isRecord(metaInput.scrapedData)
      ? metaInput.scrapedData
      : {};
    for (const v of [
      scraped.pdfFileId,
      metaInput.pdfFileId,
      extra.pdfFileId,
      extra.fileId,
      metaInput.fileId,
    ]) {
      if (typeof v === 'string' && v.length > 0) return v;
    }
    return undefined;
  }

  async cleanupExpiredPreviews(retentionDays = 7): Promise<number> {
    const cutoff =
      retentionDays <= 0
        ? new Date()
        : new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    if (this.repo.findExpiredCapturePreviews) {
      let expiredIds: string[] = [];
      try {
        const expiredList = await this.repo.findExpiredCapturePreviews(cutoff);
        if (!Array.isArray(expiredList) || expiredList.length === 0) {
          return 0;
        }
        expiredIds = expiredList
          .map((p) => p?.id)
          .filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          );

        if (this.filesPort?.deleteFile) {
          const deleteFileFn = this.filesPort.deleteFile.bind(this.filesPort);
          await Promise.all(
            expiredList.map((p) => {
              if (p.claimedAt) return Promise.resolve();
              const pdfFileId = this.extractPreviewPdfFileId(
                p.canonicalMetadata,
              );
              const spaceId = p.spaceId;
              return pdfFileId
                ? deleteFileFn(
                    pdfFileId,
                    spaceId ? { spaceId } : undefined,
                  ).catch(() => undefined)
                : Promise.resolve();
            }),
          );
        }
      } catch {
        // Ignore blob cleanup errors during preview sweep
      }
      if (expiredIds.length > 0) {
        return this.repo.deleteExpiredCapturePreviews(cutoff, expiredIds);
      }
    }
    return this.repo.deleteExpiredCapturePreviews(cutoff);
  }
}

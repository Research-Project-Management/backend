import {
  Injectable,
  Logger,
  Optional,
  Inject,
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  IngestionSubmissionEnvelope,
  IngestionAcceptedResult,
} from '@/modules/library/ingestion/types/ingestion.types';
import {
  IngestionCommand,
  IngestionResult,
  IngestionRunSnapshot,
} from '@/modules/library/ingestion/types/ingestion.types';
import { SubmissionEnvelopeFactory } from '@/modules/library/ingestion/domain/submission-envelope.mapper';
import { IngestionRepository } from '@/modules/library/ingestion/repositories/ingestion.repository';
import { toInputJsonValue } from '@/modules/library/ingestion/repositories/retraction.repository';
import { IngestionStatus, IngestionRun, Prisma } from '@prisma/client';
import { getErrorCode } from '@/modules/library/core/domain/type-guards.domain';
import { PipelineService } from './pipeline.service';
import { QueueService } from './queue.service';
import { UrlCaptureService } from './url-capture.service';
import {
  ConfirmCapturedUrlDto,
  IngestionSubmissionDto,
  UnifiedIngestionDto,
} from '@/modules/library/ingestion/dto/ingestion.dto';
import {
  CATALOG_FACADE,
  ICatalogFacade,
  ReconcileExtractedCandidatePayload,
  gzipAsync,
  normalizeSpaceId,
} from '@/modules/library/core';
import { createHash, randomUUID } from 'crypto';
import { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';
import {
  METADATA_PORT,
  MetadataPort,
} from '@/modules/library/ingestion/types/metadata.types';
import { DistributedLockService, RedisCacheService } from '@/core';
import { LIBRARY_REDIS_KEYS } from '@/modules/library/core/config/library.config';
import {
  MetadataResolverService,
  ReResolveMetadataOptions,
  ReResolveMetadataResult,
} from './metadata-resolver.service';
import {
  IngestionRunReporterService,
  IngestionRunProgressResult,
} from './ingestion-saga.service';
import { isRetryableIngestionError } from '@/modules/library/ingestion/types/metadata.types';

@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);
  private readonly metadataResolver: MetadataResolverService;
  private readonly runReporter: IngestionRunReporterService;

  constructor(
    private readonly repo: IngestionRepository,
    private readonly pipeline: PipelineService,
    private readonly queue: QueueService,
    private readonly urlCapture: UrlCaptureService,
    @Optional()
    @Inject(CATALOG_FACADE)
    private readonly catalogFacade?: ICatalogFacade,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional()
    @Inject(METADATA_PORT)
    private readonly metadataService?: MetadataPort,
    @Optional()
    metadataResolver?: MetadataResolverService,
    @Optional()
    runReporter?: IngestionRunReporterService,
    @Optional()
    private readonly cache?: RedisCacheService,
    @Optional()
    private readonly lockService?: DistributedLockService,
  ) {
    this.metadataResolver =
      metadataResolver ??
      new MetadataResolverService(this.catalogFacade, this.metadataService);
    this.runReporter =
      runReporter ?? new IngestionRunReporterService(this.repo, this.queue);
  }

  /**
   * Primary Fast-Path Submission Entry Point (Async 202 Contract)
   */
  /**
   * Computes deterministic SHA-256 request payload hash including overrides, collections, and tags.
   */
  public computeRequestHash(envelope: IngestionSubmissionEnvelope): string {
    const projectId = envelope.projectId ?? '';
    const userId = envelope.userId;
    if (!userId) {
      throw new BadRequestException(
        'User context (userId) is required for ingestion submission',
      );
    }
    return createHash('sha256')
      .update(
        JSON.stringify({
          projectId,
          payload: envelope.payload,
          overrides: envelope.overrides,
          collectionIds: envelope.collectionIds,
          tagIds: envelope.tagIds,
        }),
      )
      .digest('hex');
  }

  private verifyAndMapExistingRun(
    existingRun: IngestionRun,
    requestHash: string,
    effectiveProjectId?: string | null,
    personalSpaceId?: string,
  ): IngestionAcceptedResult {
    if (existingRun.inputHash !== requestHash) {
      throw new UnprocessableEntityException(
        'Idempotency key reused with different request payload',
      );
    }

    const resolvedProjectId =
      normalizeSpaceId(effectiveProjectId) || normalizeSpaceId(personalSpaceId);
    return {
      runId: existingRun.id,
      statusUrl: `/api/v1/spaces/${resolvedProjectId || personalSpaceId}/library/ingestion/runs/${existingRun.id}`,
      acceptedAt: existingRun.startedAt
        ? existingRun.startedAt.toISOString()
        : new Date().toISOString(),
      requestHash,
      status: existingRun.status,
      existingItemId: existingRun.itemId ?? undefined,
      deduplicated: true,
    };
  }

  private readonly inFlightIdempotencyLocks = new Map<
    string,
    Promise<IngestionAcceptedResult>
  >();

  async submitFromDto(params: {
    dto: IngestionSubmissionDto;
    userId: string;
    projectId?: string;
    idempotencyKey?: string;
  }): Promise<IngestionAcceptedResult> {
    const envelope = SubmissionEnvelopeFactory.fromSubmissionDto(params);
    return this.submit(envelope);
  }

  async ingestUnifiedDto(params: {
    dto: UnifiedIngestionDto;
    userId: string;
    projectId?: string;
    idempotencyKey?: string;
  }): Promise<IngestionResult> {
    const command = SubmissionEnvelopeFactory.mapUnifiedDtoToCommand(params);
    return this.ingest(command);
  }

  /**
   * Primary Fast-Path Submission Entry Point (Async 202 Contract)
   */
  async submit(
    envelope: IngestionSubmissionEnvelope,
    options?: { enqueue?: boolean; skipAsyncDispatch?: boolean },
  ): Promise<IngestionAcceptedResult> {
    if (!envelope.userId) {
      throw new BadRequestException(
        'User context (userId) is required for ingestion submission',
      );
    }

    const idempotencyKey = envelope.idempotencyKey?.trim();
    if (idempotencyKey) {
      const lockKey = LIBRARY_REDIS_KEYS.ingestionLock(
        envelope.userId,
        envelope.projectId,
        idempotencyKey,
      );

      if (this.lockService && this.cache?.isReady()) {
        const lockToken = await this.lockService.acquireLock(lockKey, 30000);
        if (!lockToken) {
          // Lock held by concurrent pod/process: wait briefly for existing run to be committed
          await new Promise((resolve) => setTimeout(resolve, 300));
          const existingRun = await this.repo.findRunByIdempotencyKey(
            { userId: envelope.userId, projectId: envelope.projectId ?? null },
            idempotencyKey,
          );
          if (existingRun) {
            return this.verifyAndMapExistingRun(
              existingRun,
              this.computeRequestHash(envelope),
              envelope.projectId,
              envelope.userId,
            );
          }
        } else {
          try {
            return await this.executeSubmit(envelope, idempotencyKey, options);
          } finally {
            await this.lockService.releaseLock(lockKey, lockToken);
          }
        }
      }

      const inFlight = this.inFlightIdempotencyLocks.get(lockKey);
      if (inFlight) {
        return inFlight;
      }
      const promise = this.executeSubmit(envelope, idempotencyKey, options);
      this.inFlightIdempotencyLocks.set(lockKey, promise);
      try {
        return await promise;
      } finally {
        this.inFlightIdempotencyLocks.delete(lockKey);
      }
    }

    return this.executeSubmit(envelope, undefined, options);
  }

  private async executeSubmit(
    envelope: IngestionSubmissionEnvelope,
    idempotencyKey?: string,
    options?: { enqueue?: boolean; skipAsyncDispatch?: boolean },
  ): Promise<IngestionAcceptedResult> {
    const projectId = envelope.projectId ?? '';
    const userId = envelope.userId;
    if (!userId) {
      throw new BadRequestException(
        'User context (userId) is required for ingestion submission',
      );
    }
    let offloadedFileId: string | undefined;

    const requestHash = this.computeRequestHash(envelope);

    // 1. Idempotency Check & Atomic Claim
    if (idempotencyKey) {
      const existingRun = await this.repo.findRunByIdempotencyKey(
        { userId: envelope.userId, projectId: envelope.projectId ?? null },
        idempotencyKey,
      );

      if (existingRun) {
        return this.verifyAndMapExistingRun(
          existingRun,
          requestHash,
          envelope.projectId,
          envelope.userId,
        );
      }
    }

    // Claim Check Pattern: If record payload exceeds 32KB, offload compressed payload to Storage
    const targetSpaceId = envelope.projectId || userId;
    let effectivePayload = envelope.payload;
    if (
      envelope.payload.kind === 'RECORD' &&
      envelope.payload.content &&
      envelope.payload.content.length > 32 * 1024 &&
      this.filesPort?.uploadFile
    ) {
      try {
        const rawBuffer = Buffer.from(envelope.payload.content, 'utf-8');
        const compressed = await gzipAsync(rawBuffer);
        const uploadResult = await this.filesPort.uploadFile({
          userId,
          spaceId: targetSpaceId,
          filename: `ingest_${envelope.payload.format.toLowerCase()}_${randomUUID().slice(0, 8)}.json.gz`,
          buffer: compressed,
          mimeType: 'application/gzip',
        });

        if (uploadResult?.fileId) {
          offloadedFileId = uploadResult.fileId;
          effectivePayload = {
            kind: 'RECORD',
            format: envelope.payload.format,
            isOffloaded: true,
            fileId: uploadResult.fileId,
            storageKey: uploadResult.path,
            byteSize: compressed.length,
            uncompressedSize: rawBuffer.length,
          };
          this.logger.log(
            `[ClaimCheck] Offloaded large ${envelope.payload.format} record payload (${rawBuffer.length}B -> ${compressed.length}B compressed) to storage fileId=${uploadResult.fileId}`,
          );
        }
      } catch (offloadErr: unknown) {
        const offloadMsg =
          offloadErr instanceof Error ? offloadErr.message : String(offloadErr);
        this.logger.warn(
          `[ClaimCheck] Failed to offload record payload to storage: ${offloadMsg}. Falling back to inline.`,
        );
      }
    }

    const envelopeToPersist: IngestionSubmissionEnvelope = {
      ...envelope,
      payload: effectivePayload,
    };

    // 2. Create IngestionRun Record with Race Condition Protection (P2002)
    let run: IngestionRun;
    try {
      run = await this.repo.createRun(
        { userId: envelope.userId, projectId },
        {
          inputParams: toInputJsonValue(envelopeToPersist),
          inputHash: requestHash,
          idempotencyKey,
          contractVersion: envelope.contractVersion || '1.0.0',
        },
      );
    } catch (err: unknown) {
      const isP2002 =
        getErrorCode(err) === 'P2002' ||
        (err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002') ||
        (err instanceof Error && err.message.includes('Unique constraint'));

      // If a concurrent request inserted with the exact same (userId, projectId, idempotencyKey), Prisma throws P2002
      if (idempotencyKey && isP2002) {
        if (offloadedFileId && this.filesPort?.deleteFile) {
          this.filesPort
            .deleteFile(offloadedFileId, { spaceId: targetSpaceId })
            .catch(() => {});
        }
        const raceRun = await this.repo.findRunByIdempotencyKey(
          { userId: envelope.userId, projectId: envelope.projectId ?? null },
          idempotencyKey,
        );
        if (raceRun) {
          return this.verifyAndMapExistingRun(
            raceRun,
            requestHash,
            envelope.projectId,
            envelope.userId,
          );
        }
      }
      if (offloadedFileId && this.filesPort?.deleteFile) {
        this.filesPort
          .deleteFile(offloadedFileId, { spaceId: targetSpaceId })
          .catch(() => {});
      }
      throw err;
    }

    const runId = run?.id || randomUUID();
    const resolvedProjectId = normalizeSpaceId(envelope.projectId);
    const statusUrl = `/api/v1/spaces/${resolvedProjectId || envelope.userId}/library/ingestion/runs/${runId}`;

    // 3. Return the durable run immediately and dispatch to IngestionQueueService
    // for bounded concurrency and worker resilience (unless direct synchronous execution is requested).
    const shouldEnqueue =
      (options?.enqueue ?? true) && !options?.skipAsyncDispatch;
    let finalStatus = run?.status || IngestionStatus.PENDING;
    if (shouldEnqueue) {
      try {
        await this.queue.enqueue(runId, projectId, envelopeToPersist);
      } catch (enqueueErr: unknown) {
        const errMsg =
          enqueueErr instanceof Error ? enqueueErr.message : String(enqueueErr);
        this.logger.error(
          `Failed to enqueue ingestion run ${runId}: ${errMsg}`,
        );
        finalStatus = IngestionStatus.FAILED_RETRYABLE;
        await this.repo
          .updateRunStatus(
            { userId: envelope.userId, projectId: envelope.projectId },
            runId,
            IngestionStatus.FAILED_RETRYABLE,
            {
              lastError: `Failed to enqueue ingestion run: ${errMsg}`,
            },
          )
          .catch((repoErr: unknown) => {
            this.logger.error(
              `Failed to mark run ${runId} as FAILED_RETRYABLE after queue failure: ${repoErr instanceof Error ? repoErr.message : String(repoErr)}`,
            );
          });
      }
    }

    return {
      runId,
      statusUrl,
      acceptedAt: run?.startedAt
        ? run.startedAt.toISOString()
        : new Date().toISOString(),
      requestHash,
      status: finalStatus,
      existingItemId: run?.itemId ?? undefined,
      deduplicated: false,
    };
  }

  /**
   * Executes the multi-stage ingestion pipeline.
   * Delegated to PipelineService.
   */
  async executePipeline(
    runId: string,
    projectId: string,
    envelope: IngestionSubmissionEnvelope,
  ): Promise<void> {
    return this.pipeline.executePipeline(runId, projectId, envelope);
  }

  async getRunStatus(
    userIdOrSpaceId: string,
    runId: string,
    projectId?: string,
  ): Promise<IngestionRunSnapshot> {
    return this.runReporter.getRunStatus(userIdOrSpaceId, runId, projectId);
  }

  async getRunProgress(
    userIdOrSpaceId: string,
    runId: string,
    projectId?: string,
  ): Promise<IngestionRunProgressResult> {
    return this.runReporter.getRunProgress(userIdOrSpaceId, runId, projectId);
  }

  async retryRun(
    userIdOrSpaceId: string,
    runId: string,
    projectId?: string,
  ): Promise<{
    runId: string;
    status: IngestionStatus;
    message: string;
  }> {
    return this.runReporter.retryRun(userIdOrSpaceId, runId, projectId);
  }

  /**
   * Unified synchronous/direct ingestion entry point.
   * Delegates to modern IngestionPipelineRunner via mapped envelope.
   */
  async ingest(
    commandOrUserId: IngestionCommand | string,
    payloadOrOptions?: IngestionCommand | { projectId?: string },
    options?: { projectId?: string },
  ): Promise<IngestionResult> {
    let command: IngestionCommand;
    if (typeof commandOrUserId === 'string') {
      if (
        payloadOrOptions &&
        typeof payloadOrOptions === 'object' &&
        'source' in payloadOrOptions
      ) {
        command = {
          ...payloadOrOptions,
          userId: payloadOrOptions.userId || commandOrUserId,
          projectId:
            options?.projectId ?? payloadOrOptions.projectId ?? undefined,
        };
      } else {
        throw new BadRequestException(
          'Ingestion command payload is required when calling ingest with userId',
        );
      }
    } else {
      command = commandOrUserId;
    }

    const rawProjectId =
      command.projectId && command.projectId !== command.userId
        ? command.projectId
        : options?.projectId;
    const projectId = rawProjectId || '';
    const envelope = SubmissionEnvelopeFactory.fromCommand(projectId, command);

    const submissionRes = await this.submit(envelope, {
      enqueue: false,
      skipAsyncDispatch: true,
    });
    const runId = submissionRes.runId;

    if (
      submissionRes.deduplicated &&
      !submissionRes.existingItemId &&
      (submissionRes.status === IngestionStatus.RUNNING ||
        submissionRes.status === IngestionStatus.PENDING)
    ) {
      return {
        runId,
        status: 'processing',
        attachmentIds: [],
        deduplicated: true,
      };
    }

    if (submissionRes.deduplicated && submissionRes.existingItemId) {
      const item = this.catalogFacade
        ? await this.catalogFacade
            .getItem(
              envelope.userId!,
              submissionRes.existingItemId,
              projectId || undefined,
            )
            .catch(() => undefined)
        : undefined;

      return {
        runId,
        status: 'completed',
        itemId: submissionRes.existingItemId,
        attachmentIds: [],
        deduplicated: true,
        item,
      };
    }

    try {
      this.runReporter.clearRunTracking(runId);
      if (
        this.queue &&
        typeof this.queue.runWithConcurrencySlot === 'function'
      ) {
        await this.queue.runWithConcurrencySlot(runId, () =>
          this.pipeline.executePipeline(runId, projectId, envelope),
        );
      } else {
        await this.pipeline.executePipeline(runId, projectId, envelope);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Ingestion pipeline failed for run ${runId}: ${errMsg}`,
      );
      const isRetryable = this.isRetryableIngestionError(err, envelope);
      const targetStatus = isRetryable
        ? IngestionStatus.FAILED_RETRYABLE
        : IngestionStatus.FAILED_FINAL;
      const runScope = projectId || envelope.userId || '';
      await this.runReporter.transitionRunToFailedIfActive(
        runScope,
        runId,
        targetStatus,
        errMsg,
      );

      return {
        runId,
        status: 'failed',
        attachmentIds: [],
        deduplicated: false,
        errorMessage: errMsg || 'Pipeline execution failed',
      };
    }

    const updatedRun = await this.repo.findRunById(
      { userId: envelope.userId, projectId: projectId || undefined },
      runId,
    );
    const itemId = updatedRun?.itemId ?? undefined;
    const item =
      itemId && this.catalogFacade
        ? await this.catalogFacade
            .getItem(envelope.userId!, itemId, projectId || undefined)
            .catch(() => undefined)
        : undefined;

    return {
      runId,
      status:
        updatedRun?.status === IngestionStatus.FAILED_FINAL ||
        updatedRun?.status === IngestionStatus.FAILED_RETRYABLE
          ? 'failed'
          : 'completed',
      itemId,
      attachmentIds: [],
      deduplicated: false,
      item,
      errorMessage: updatedRun?.lastError ?? undefined,
    };
  }

  private isRetryableIngestionError(
    err: unknown,
    envelope?: IngestionSubmissionEnvelope,
  ): boolean {
    return isRetryableIngestionError(err, envelope, this.pipeline);
  }

  async captureUrl(
    url: string,
    contextOrProjectId:
      | string
      | {
          projectId?: string;
          userId?: string;
        },
  ) {
    return this.urlCapture.captureUrl(url, contextOrProjectId);
  }

  async confirmCapturedUrl(
    projectId: string,
    userId: string,
    dto: ConfirmCapturedUrlDto,
  ) {
    return this.urlCapture.confirmCapturedUrl(projectId, userId, dto);
  }

  async cleanupExpiredPreviews(retentionDays = 7): Promise<number> {
    return this.urlCapture.cleanupExpiredPreviews(retentionDays);
  }

  /**
   * Scheduled/triggered maintenance GC that reaps:
   * 1. Offloaded claim-check blobs (`inputParams.payload.fileId`) when an IngestionRun reaches terminal status,
   * 2. Expired CapturePreview rows and their unconfirmed PDF blobs (`pdfFileId` / `fileId`) from filesPort,
   * 3. Old terminal IngestionRun rows (> 7 days).
   */
  async runMaintenanceGc(options?: {
    envelope?: IngestionSubmissionEnvelope;
    retentionDays?: number;
  }): Promise<{
    deletedClaimCheckBlob: boolean;
    expiredPreviewsDeleted: number;
    purgedRuns: number;
  }> {
    if (typeof this.pipeline?.runMaintenanceGc === 'function') {
      return this.pipeline.runMaintenanceGc(options);
    }
    const expiredPreviewsDeleted = await this.urlCapture
      .cleanupExpiredPreviews(options?.retentionDays ?? 0)
      .catch(() => 0);
    const purgedRuns = await this.repo
      .purgeOldRuns(options?.retentionDays ?? 7)
      .catch(() => 0);
    return { deletedClaimCheckBlob: false, expiredPreviewsDeleted, purgedRuns };
  }

  /**
   * Re-resolves bibliographic metadata for an existing library item on demand.
   * Queries Open Academic Mirrors (CrossRef, arXiv, PubMed, EuropePMC) and harmonizes fields.
   */
  async reResolveMetadata(
    userId: string,
    itemId: string,
    options?: ReResolveMetadataOptions,
    projectId?: string,
  ): Promise<ReResolveMetadataResult> {
    return this.metadataResolver.reResolveMetadata(
      userId,
      itemId,
      options,
      projectId,
    );
  }

  async reconcileExtractedCandidate(
    payload: ReconcileExtractedCandidatePayload,
  ) {
    return this.metadataResolver.reconcileExtractedCandidate(payload);
  }

  async findReviewCases(
    scope: { userId?: string; projectId?: string | null } | string,
    options?: { status?: string; limit?: number },
  ) {
    return this.repo.findReviewCases(scope, options);
  }

  async updateReviewCaseStatus(
    scope: { userId?: string; projectId?: string | null } | string,
    id: string,
    status:
      'OPEN' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'DISMISSED' | 'RESOLVED',
  ) {
    return this.repo.updateReviewCaseStatus(scope, id, status);
  }
}

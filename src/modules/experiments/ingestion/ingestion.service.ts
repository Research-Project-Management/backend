import * as crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LRUCache } from 'lru-cache';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { ExperimentsAccessService } from '../core/access.service';
import {
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactStage,
  parseMetricMap,
  parseParamMap,
} from '../core/types/experiments.type';
import { GovernanceRepository } from '../governance/governance.repository';
import { GovernanceService } from '../governance/governance.service';
import type { EvaluationKind } from '../runs/domain/evaluations.domain';
import { EvaluationsService } from '../runs/evaluations.service';
import { type CreateRunInput, RunService } from '../runs/run.service';
import {
  buildPythonFluxSdkSource,
  buildTypeScriptFluxSdkSource,
} from './domain/sdk-bundle.domain';
import { buildInstallablePythonSdkZipBuffer } from './domain/sdk-package.domain';
import {
  completeIngestedArtifact,
  presignIngestedArtifact,
  uploadIngestedArtifactBuffer,
} from './ingestion-cas.service';
import { IngestionRepository } from './ingestion.repository';

@Injectable()
export class IngestionService {
  private readonly sdkZipCache = new LRUCache<string, Buffer>({ max: 32 });
  constructor(
    private readonly governanceRepo: GovernanceRepository,
    private readonly runService: RunService,
    @Optional()
    private readonly ingestionRepo?: IngestionRepository,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional()
    private readonly governanceService?: GovernanceService,
    @Optional()
    private readonly evaluationsService?: EvaluationsService,
    @Optional()
    private readonly events?: EventEmitter2,
    @Optional()
    private readonly accessService?: ExperimentsAccessService,
  ) {}
  getSdkBundle(filename: string, baseUrl: string) {
    const clean = filename.trim().toLowerCase();
    if (clean === 'flux-exp-sdk-python.zip') {
      let cached = this.sdkZipCache.get(baseUrl);
      if (!cached) {
        cached = buildInstallablePythonSdkZipBuffer(baseUrl);
        this.sdkZipCache.set(baseUrl, cached);
      }
      return {
        filename: 'flux-exp-sdk-python.zip',
        contentType: 'application/zip',
        source: cached,
      };
    }
    if (clean === 'flux-exp-sdk-typescript.ts') {
      return {
        filename: 'flux-exp-sdk-typescript.ts',
        contentType: 'text/typescript; charset=utf-8',
        source: buildTypeScriptFluxSdkSource(baseUrl),
      };
    }
    if (clean === 'flux-exp-sdk-python.py') {
      return {
        filename: 'flux-exp-sdk-python.py',
        contentType: 'text/x-python; charset=utf-8',
        source: buildPythonFluxSdkSource(baseUrl),
      };
    }
    throw new NotFoundException(`Unknown SDK bundle: ${filename}`);
  }
  async authenticateToken(rawToken: string | undefined) {
    if (!rawToken || !rawToken.startsWith('flx_exp_')) {
      throw new UnauthorizedException(
        'Invalid or missing experiment ingestion token',
      );
    }
    const tokenHash = crypto
      .createHash('sha256')
      .update(rawToken)
      .digest('hex');
    const token = await this.governanceRepo.findActiveTokenByHash(tokenHash);
    if (!token) {
      throw new UnauthorizedException(
        'Experiment ingestion token is invalid or revoked',
      );
    }
    if (this.accessService) {
      try {
        await this.accessService.assertSpaceAccess(
          token.createdById,
          token.spaceId,
          'write',
        );
      } catch {
        throw new UnauthorizedException(
          'Experiment ingestion token creator no longer has write access',
        );
      }
    }
    await this.governanceRepo.touchTokenLastUsed(token.id);
    return { spaceId: token.spaceId, userId: token.createdById };
  }
  /** Rejects ingestion into frozen runs (and, optionally, non-running runs). */
  private async assertRunIngestible(
    spaceId: string,
    runId: string,
    opts: { requireRunning?: boolean } = {},
  ) {
    const run = await this.runService.getById(spaceId, runId);
    if (run.isFrozen) {
      throw new ConflictException('Run is frozen and cannot be modified');
    }
    if (opts.requireRunning && run.status !== 'running') {
      throw new ConflictException(`Run is not running (status: ${run.status})`);
    }
    return run;
  }
  async startRun(
    rawToken: string | undefined,
    payload: Omit<CreateRunInput, 'spaceId' | 'userId'>,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.runService.create({
      ...payload,
      ...ctx,
      captureSource: 'sdk',
      status: 'running',
    });
  }
  async heartbeatRun(rawToken: string | undefined, runId: string) {
    const ctx = await this.authenticateToken(rawToken);
    await this.assertRunIngestible(ctx.spaceId, runId, {
      requireRunning: true,
    });
    return this.runService.heartbeat(ctx.spaceId, runId);
  }
  async pushMetrics(
    rawToken: string | undefined,
    runId: string,
    points: ReadonlyArray<{ key: string; step: number; value: number }>,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.runService.appendMetrics(ctx.spaceId, runId, points);
  }

  async pushLogs(
    rawToken: string | undefined,
    runId: string,
    entries: ReadonlyArray<{ level?: string; message: string }>,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.runService.appendLogs(ctx.spaceId, runId, entries);
  }

  async pushEvaluations(
    rawToken: string | undefined,
    runId: string,
    entries: ReadonlyArray<{
      kind: EvaluationKind;
      key: string;
      step?: number;
      payload: Record<string, unknown>;
    }>,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    if (!this.evaluationsService) {
      return { count: 0 };
    }
    return this.evaluationsService.appendEvaluations(
      ctx.spaceId,
      runId,
      entries,
    );
  }

  async pushBatch(
    rawToken: string | undefined,
    runId: string,
    payload: {
      metrics?: ReadonlyArray<{ key: string; step: number; value: number }>;
      logs?: ReadonlyArray<{ level?: string; message: string }>;
      evaluations?: ReadonlyArray<{
        kind: EvaluationKind;
        key: string;
        step?: number;
        payload: Record<string, unknown>;
      }>;
      hyperparameters?: Record<string, unknown>;
      summaryMetrics?: Record<string, unknown>;
      systemMetadata?: Record<string, unknown>;
      tags?: readonly string[];
    },
    rawIdempotencyKey?: string,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    const idempotencyKey = rawIdempotencyKey?.trim();
    const requestHash = idempotencyKey
      ? crypto
          .createHash('sha256')
          .update(JSON.stringify({ runId, payload }))
          .digest('hex')
      : undefined;
    const scopedIdempotencyKey = idempotencyKey
      ? `experiments:run:${runId}:${idempotencyKey}`
      : undefined;

    if (
      scopedIdempotencyKey &&
      requestHash &&
      this.ingestionRepo &&
      typeof this.ingestionRepo.beginExperimentBatchIdempotency === 'function'
    ) {
      const gate = await this.ingestionRepo.beginExperimentBatchIdempotency({
        spaceId: ctx.spaceId,
        actorId: ctx.userId,
        key: scopedIdempotencyKey,
        requestHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      if (gate.kind === 'replay') return gate.responseBody;
      if (gate.kind === 'conflict') {
        throw new ConflictException(
          'Idempotency-Key was already used with a different batch payload',
        );
      }
      if (gate.kind === 'in_progress') {
        throw new ConflictException(
          'A batch with this Idempotency-Key is currently in progress',
        );
      }
    }

    try {
      const existing = await this.assertRunIngestible(ctx.spaceId, runId);

      const hasParams = payload.hyperparameters !== undefined;
      const hasSummary = payload.summaryMetrics !== undefined;
      const hasSysMeta = payload.systemMetadata !== undefined;
      const hasTags = payload.tags !== undefined;

      if (hasParams || hasSummary || hasSysMeta || hasTags) {
        if (typeof this.runService.mergeJsonFields === 'function') {
          await this.runService.mergeJsonFields(ctx.spaceId, runId, {
            ...(hasParams ? { hyperparameters: payload.hyperparameters } : {}),
            ...(hasSummary ? { summaryMetrics: payload.summaryMetrics } : {}),
            ...(hasSysMeta ? { systemMetadata: payload.systemMetadata } : {}),
            ...(hasTags ? { tags: payload.tags } : {}),
          });
        } else {
          await this.runService.update(ctx.spaceId, runId, {
            ...(hasParams
              ? {
                  hyperparameters: {
                    ...parseParamMap(existing.hyperparameters),
                    ...parseParamMap(payload.hyperparameters),
                  },
                }
              : {}),
            ...(hasSummary
              ? {
                  summaryMetrics: {
                    ...parseMetricMap(existing.summaryMetrics),
                    ...parseMetricMap(payload.summaryMetrics),
                  },
                }
              : {}),
            ...(hasSysMeta ? { systemMetadata: payload.systemMetadata } : {}),
            ...(hasTags ? { tags: payload.tags } : {}),
          });
        }
      }

      if (payload.metrics && payload.metrics.length > 0) {
        await this.runService.appendMetrics(
          ctx.spaceId,
          runId,
          payload.metrics,
        );
      }

      if (payload.logs && payload.logs.length > 0) {
        await this.runService.appendLogs(ctx.spaceId, runId, payload.logs);
      }

      if (
        payload.evaluations &&
        payload.evaluations.length > 0 &&
        this.evaluationsService
      ) {
        await this.evaluationsService.appendEvaluations(
          ctx.spaceId,
          runId,
          payload.evaluations,
        );
      }

      let ashaDecision: {
        shouldPrune: boolean;
        rung: number | null;
        threshold: number | null;
      } | null = null;

      if (
        existing.sweepId &&
        payload.metrics &&
        payload.metrics.length > 0 &&
        this.governanceService
      ) {
        const decision = await this.governanceService.evaluateAshaForRun({
          spaceId: ctx.spaceId,
          sweepId: existing.sweepId,
          runId,
          metrics: payload.metrics,
        });
        if (decision) {
          ashaDecision = {
            shouldPrune: decision.shouldPrune,
            rung: decision.rung,
            threshold: decision.threshold,
          };
        }
      }

      const result = {
        metricsLogged: payload.metrics?.length ?? 0,
        logsLogged: payload.logs?.length ?? 0,
        updatedRun: hasParams || hasSummary || hasSysMeta || hasTags,
        ...(ashaDecision
          ? { shouldPrune: ashaDecision.shouldPrune, pruner: ashaDecision }
          : {}),
      };

      if (scopedIdempotencyKey && this.ingestionRepo) {
        await this.ingestionRepo.completeExperimentBatchIdempotency(
          ctx.spaceId,
          scopedIdempotencyKey,
          result,
        );
      }
      return result;
    } catch (error) {
      if (scopedIdempotencyKey && this.ingestionRepo) {
        await this.ingestionRepo.releaseExperimentBatchIdempotency(
          ctx.spaceId,
          scopedIdempotencyKey,
        );
      }
      throw error;
    }
  }

  async finishRun(
    rawToken: string | undefined,
    runId: string,
    payload: {
      status: 'completed' | 'failed' | 'cancelled';
      summaryMetrics?: Record<string, unknown>;
      durationMs?: number;
      exitReason?: string;
      notes?: string;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    const existing = await this.assertRunIngestible(ctx.spaceId, runId);
    if (existing.status !== 'running') {
      // Idempotent: a finished run keeps its first terminal state.
      return existing;
    }
    return this.runService.update(ctx.spaceId, runId, payload);
  }

  async askSweepTrial(
    rawToken: string | undefined,
    sweepId: string,
    payload: {
      runName?: string;
      device?: string;
      gitBranch?: string;
      gitCommit?: string;
      tags?: readonly string[];
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    if (!this.governanceService) {
      throw new BadRequestException('Governance HPO service is unavailable');
    }
    return this.governanceService.askSweepTrial({
      ...payload,
      spaceId: ctx.spaceId,
      userId: ctx.userId,
      sweepId,
    });
  }

  async attestCapsule(
    rawToken: string | undefined,
    capsuleId: string,
    payload: {
      observedMetrics: Record<string, unknown>;
      checksumsPassed?: boolean;
      tolerance?: number;
      verifierHost?: string;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    if (!this.governanceService) {
      throw new BadRequestException('Governance service is unavailable');
    }
    return this.governanceService.attestCapsule({
      ...payload,
      spaceId: ctx.spaceId,
      userId: ctx.userId,
      capsuleId,
    });
  }

  async presignArtifact(
    rawToken: string | undefined,
    payload: {
      filename: string;
      mimeType?: string;
      sizeBytes: number;
      sha256?: string;
      kind: ArtifactKind;
      name?: string;
      version?: string;
      format?: string;
      stage?: ArtifactStage;
      description?: string;
      runId?: string;
      role?: ArtifactRole;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    const res = await presignIngestedArtifact(
      {
        ...ctx,
        runService: this.runService,
        ingestionRepo: this.ingestionRepo,
        filesPort: this.filesPort,
      },
      payload,
    );
    if (res.deduplicated && 'artifact' in res && res.artifact) {
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
        spaceId: ctx.spaceId,
        artifactId: res.artifact.id,
        runId: res.artifact.linkedRunId,
        action: 'created',
      });
    }
    return res;
  }

  async completeArtifact(
    rawToken: string | undefined,
    payload: {
      mode: 'single' | 'multipart';
      storageKey?: string;
      sessionId?: string;
      parts?: ReadonlyArray<{ partNumber: number; etag: string }>;
      filename: string;
      mimeType?: string;
      sizeBytes?: number;
      sha256?: string;
      kind: ArtifactKind;
      name?: string;
      version?: string;
      format?: string;
      stage?: ArtifactStage;
      description?: string;
      runId?: string;
      role?: ArtifactRole;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    const artifact = await completeIngestedArtifact(
      {
        ...ctx,
        runService: this.runService,
        ingestionRepo: this.ingestionRepo,
        filesPort: this.filesPort,
      },
      payload,
    );
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId: ctx.spaceId,
      artifactId: artifact.id,
      runId: artifact.linkedRunId,
      action: 'created',
    });
    return artifact;
  }

  async uploadArtifactWithContext(
    ctx: { spaceId: string; userId: string },
    input: {
      buffer: Buffer;
      filename: string;
      mimeType: string;
      fields: Record<string, string>;
    },
  ) {
    const artifact = await uploadIngestedArtifactBuffer(
      {
        ...ctx,
        runService: this.runService,
        ingestionRepo: this.ingestionRepo,
        filesPort: this.filesPort,
      },
      input,
    );
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId: ctx.spaceId,
      artifactId: artifact.id,
      runId: artifact.linkedRunId,
      action: 'created',
    });
    return artifact;
  }

  async uploadArtifact(
    rawToken: string | undefined,
    input: {
      buffer: Buffer;
      filename: string;
      mimeType: string;
      fields: Record<string, string>;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.uploadArtifactWithContext(ctx, input);
  }
}

import * as crypto from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  type ArtifactRole,
  parseMetricMap,
  parseParamMap,
} from '../core/types/experiments.type';
import { GovernanceRepository } from '../governance/governance.repository';
import { type CreateRunInput, RunService } from '../runs/run.service';
import { IngestionRepository } from './ingestion.repository';

function parseArtifactKind(raw: string | undefined): ArtifactKind {
  if (raw && (ARTIFACT_KINDS as readonly string[]).includes(raw)) {
    return raw as ArtifactKind;
  }
  return 'checkpoint';
}

function splitNameAndExt(filename: string): {
  stem: string;
  ext: string | null;
} {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) {
    return { stem: filename, ext: null };
  }
  return {
    stem: filename.slice(0, dot),
    ext: filename
      .slice(dot + 1)
      .toLowerCase()
      .slice(0, 32),
  };
}

@Injectable()
export class IngestionService {
  constructor(
    private readonly governanceRepo: GovernanceRepository,
    private readonly runService: RunService,
    @Optional()
    private readonly ingestionRepo?: IngestionRepository,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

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
    await this.governanceRepo.touchTokenLastUsed(token.id);
    return { spaceId: token.spaceId, userId: token.createdById };
  }

  async startRun(
    rawToken: string | undefined,
    payload: Omit<CreateRunInput, 'spaceId' | 'userId'>,
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.runService.create({ ...payload, ...ctx, status: 'running' });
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

  async pushBatch(
    rawToken: string | undefined,
    runId: string,
    payload: {
      metrics?: ReadonlyArray<{ key: string; step: number; value: number }>;
      logs?: ReadonlyArray<{ level?: string; message: string }>;
      hyperparameters?: Record<string, unknown>;
      summaryMetrics?: Record<string, unknown>;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    const existing = await this.runService.getById(ctx.spaceId, runId);

    const hasParams = payload.hyperparameters !== undefined;
    const hasSummary = payload.summaryMetrics !== undefined;

    if (hasParams || hasSummary) {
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
      });
    }

    if (payload.metrics && payload.metrics.length > 0) {
      await this.runService.appendMetrics(ctx.spaceId, runId, payload.metrics);
    }

    if (payload.logs && payload.logs.length > 0) {
      await this.runService.appendLogs(ctx.spaceId, runId, payload.logs);
    }

    return {
      metricsLogged: payload.metrics?.length ?? 0,
      logsLogged: payload.logs?.length ?? 0,
      updatedRun: hasParams || hasSummary,
    };
  }

  async finishRun(
    rawToken: string | undefined,
    runId: string,
    payload: {
      status: 'completed' | 'failed' | 'cancelled';
      summaryMetrics?: Record<string, unknown>;
      durationMs?: number;
      notes?: string;
    },
  ) {
    const ctx = await this.authenticateToken(rawToken);
    return this.runService.update(ctx.spaceId, runId, payload);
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
    if (!this.filesPort || !this.ingestionRepo) {
      throw new BadRequestException(
        'Binary CAS artifact storage is not configured',
      );
    }

    const cleanRunId = input.fields.runId?.trim() || null;
    if (cleanRunId) {
      await this.runService.getById(ctx.spaceId, cleanRunId);
    }

    const { stem, ext } = splitNameAndExt(input.filename);
    const kind = parseArtifactKind(input.fields.kind?.trim());
    const name = input.fields.name?.trim() || stem || 'artifact';
    const version = input.fields.version?.trim() || 'v1';
    const role: ArtifactRole =
      input.fields.role?.trim() === 'input' ? 'input' : 'output';
    const description = input.fields.description?.trim() || null;
    const sha256 = crypto
      .createHash('sha256')
      .update(input.buffer)
      .digest('hex');
    const fileNodeId = crypto.randomUUID();

    const uploaded = await this.filesPort.uploadFile({
      userId: ctx.userId,
      filename: input.filename,
      buffer: input.buffer,
      mimeType: input.mimeType,
      spaceId: ctx.spaceId,
      ownerType: 'storage_file',
      ownerId: fileNodeId,
    });

    const artifact = await this.ingestionRepo.persistUploadedArtifact({
      spaceId: ctx.spaceId,
      userId: ctx.userId,
      fileNodeId,
      blobId: uploaded.blobId,
      filename: uploaded.filename,
      mimeType: uploaded.mimeType,
      sizeBytes: BigInt(uploaded.size),
      sha256,
      kind,
      name,
      version,
      format: input.fields.format?.trim() || ext,
      description,
      runId: cleanRunId,
      role,
    });

    return {
      id: artifact.id,
      spaceId: artifact.spaceId,
      fileNodeId,
      kind: artifact.kind,
      name: artifact.name,
      version: artifact.version,
      format: artifact.format,
      sizeBytes: uploaded.size,
      sha256,
      isDeduplicated: uploaded.isDeduplicated,
      linkedRunId: cleanRunId,
      role: cleanRunId ? role : null,
    };
  }
}

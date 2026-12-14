import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/core';
import {
  Prisma,
  IngestionRun,
  IngestionStatus,
  IngestionStage as DbIngestionStage,
  LibraryItem,
} from '@prisma/client';
import {
  IngestionStage,
  IngestionReviewCase,
} from '@/modules/library/ingestion/types/ingestion.types';
import { uuidv7 } from '@/modules/library/core';
import {
  getNumberField,
  getStringField,
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';
import { isUUID } from 'class-validator';
import {
  CreateIngestionRunData,
  CreateIngestionStageData,
  CreateIngestionReviewCaseData,
  IngestionScope,
  parseRunScope,
} from '@/modules/library/ingestion/specifications/duplicate-merge.domain';
import { toInputJsonValue } from './retraction.repository';
export type {
  CreateIngestionRunData,
  CreateIngestionStageData,
  CreateIngestionReviewCaseData,
  IngestionScope,
};
export { parseRunScope };
export type Item = LibraryItem;

function toReviewCaseFromRecord(
  obj: Record<string, unknown>,
): IngestionReviewCase {
  const toOptDate = (v: unknown): Date | null => {
    if (v instanceof Date) return v;
    if (typeof v === 'string' || typeof v === 'number') {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  };
  return {
    id: typeof obj.id === 'string' ? obj.id : '',
    userId:
      typeof obj.userId === 'string' || obj.userId === null
        ? obj.userId
        : undefined,
    projectId:
      typeof obj.projectId === 'string' || obj.projectId === null
        ? obj.projectId
        : undefined,
    ingestionRunId:
      typeof obj.ingestionRunId === 'string' ? obj.ingestionRunId : '',
    targetItemId:
      typeof obj.targetItemId === 'string' || obj.targetItemId === null
        ? obj.targetItemId
        : undefined,
    reason: typeof obj.reason === 'string' ? obj.reason : '',
    evidence: obj.evidence,
    options: obj.options,
    assignedToId:
      typeof obj.assignedToId === 'string' || obj.assignedToId === null
        ? obj.assignedToId
        : undefined,
    status: typeof obj.status === 'string' ? obj.status : 'PENDING',
    resolution:
      typeof obj.resolution === 'string' || obj.resolution === null
        ? obj.resolution
        : undefined,
    createdAt: toOptDate(obj.createdAt) ?? new Date(),
    resolvedAt: toOptDate(obj.resolvedAt),
  };
}

function parseReviewCase(val: unknown): IngestionReviewCase | null {
  if (!isRecord(val)) return null;
  if (
    typeof val.reason !== 'string' &&
    Array.isArray(val.cases) &&
    val.cases.length > 0
  ) {
    const first: unknown = val.cases[0];
    if (isRecord(first)) {
      return toReviewCaseFromRecord(first);
    }
  }
  return toReviewCaseFromRecord(val);
}

function parseReviewCases(val: unknown): IngestionReviewCase[] {
  if (!isRecord(val)) return [];
  if (Array.isArray(val.cases) && val.cases.length > 0) {
    return val.cases.filter(isRecord).map(toReviewCaseFromRecord);
  }
  const single = parseReviewCase(val);
  return single &&
    (single.id || single.reason || single.targetItemId !== undefined)
    ? [single]
    : [];
}

function toJsonValue(val: unknown): Prisma.InputJsonValue {
  return toInputJsonValue(val);
}

function idempotencyConflict(): Error & { code: 'P2002' } {
  return Object.assign(
    new Error(
      'Unique constraint failed on the fields: (user_id, idempotency_key)',
    ),
    { code: 'P2002' as const },
  );
}

@Injectable()
export class IngestionRepository {
  private readonly logger = new Logger(IngestionRepository.name);
  private static readonly MAX_CACHED_RUN_LOGS = 200;
  private readonly executionLogCache = new Map<
    string,
    Record<string, unknown>
  >();
  constructor(private readonly prisma: PrismaService) {}

  private getClient(
    tx?: Prisma.TransactionClient,
  ): PrismaService | Prisma.TransactionClient {
    return tx || this.prisma;
  }

  private setCachedExecutionLog(
    runId: string,
    log: Record<string, unknown>,
  ): void {
    if (!runId) return;
    if (this.executionLogCache.has(runId)) this.executionLogCache.delete(runId);
    else if (
      this.executionLogCache.size >= IngestionRepository.MAX_CACHED_RUN_LOGS
    ) {
      const oldestKey = this.executionLogCache.keys().next().value;
      if (oldestKey !== undefined) this.executionLogCache.delete(oldestKey);
    }
    this.executionLogCache.set(runId, log);
  }

  private async resolveExecutionLog(
    client: PrismaService | Prisma.TransactionClient,
    runId: string,
  ): Promise<Record<string, unknown> | null> {
    const cached = this.executionLogCache.get(runId);
    if (cached) return { ...cached };
    if (typeof client.ingestionRun?.findUnique !== 'function') return null;
    const existing = await client.ingestionRun.findUnique({
      where: { id: runId },
      select: { executionLog: true },
    });
    if (!existing) return null;
    const log = isRecord(existing.executionLog) ? existing.executionLog : {};
    this.setCachedExecutionLog(runId, log);
    return { ...log };
  }

  async createRun(
    scope: IngestionScope,
    data: CreateIngestionRunData,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun> {
    const { userId, projectId } = parseRunScope(scope, data.userId);
    const spaceId = projectId || userId;
    const scopeKey = projectId ? `proj:${projectId}` : `user:${userId}`;
    if (data.idempotencyKey) {
      const lockToken = `idemp:${scopeKey}:${data.idempotencyKey}`;
      const idempWhere: Prisma.IngestionRunWhereInput = {
        spaceId,
        idempotencyKey: data.idempotencyKey,
      };
      if (tx) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockToken}))`;
        const existing = await tx.ingestionRun.findFirst({ where: idempWhere });
        if (existing) throw idempotencyConflict();
      } else {
        return this.prisma.$transaction(async (innerTx) => {
          await innerTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockToken}))`;
          const existing = await innerTx.ingestionRun.findFirst({
            where: idempWhere,
          });
          if (existing) throw idempotencyConflict();
          return this.createRun(scope, data, innerTx);
        });
      }
    }
    const client = this.getClient(tx);
    const created = await client.ingestionRun.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        spaceId,
        createdById: userId,
        traceId: data.traceId ?? null,
        inputParams: data.inputParams,
        inputHash: data.inputHash,
        idempotencyKey: data.idempotencyKey ?? null,
        contractVersion: data.contractVersion || '1.0.0',
        pipelineVersion: data.pipelineVersion || '1.0.0',
        status: data.status || IngestionStatus.PENDING,
        nextRetryAt: data.nextRetryAt ?? null,
      },
    });
    if (created?.id) {
      const initialLog = isRecord(created.executionLog)
        ? created.executionLog
        : {};
      this.setCachedExecutionLog(created.id, initialLog);
    }
    return created;
  }

  async updateRunStage(
    _scope: IngestionScope,
    runId: string,
    stage: DbIngestionStage,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun> {
    return this.getClient(tx).ingestionRun.update({
      where: { id: runId },
      data: { currentStage: stage },
    });
  }

  private buildRunIdWhere(
    scope: IngestionScope | undefined,
    runId: string,
  ): Prisma.IngestionRunWhereInput {
    if (!scope) return { id: runId };
    if (typeof scope === 'object') {
      if (scope.projectId && isUUID(scope.projectId))
        return { id: runId, spaceId: scope.projectId };
      if (scope.userId && scope.userId !== 'system' && isUUID(scope.userId))
        return { id: runId, spaceId: scope.userId };
      return { id: runId, spaceId: '00000000-0000-0000-0000-000000000000' };
    }
    const trimmed = scope.trim();
    if (
      !trimmed ||
      trimmed === 'system' ||
      trimmed === 'user' ||
      trimmed === 'me' ||
      !isUUID(trimmed)
    ) {
      return { id: runId, spaceId: '00000000-0000-0000-0000-000000000000' };
    }
    return { id: runId, spaceId: trimmed };
  }

  async findRunById(
    scope: { userId?: string; projectId?: string } | string,
    runId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<
    | (IngestionRun & {
        stages: IngestionStage[];
        reviews: IngestionReviewCase[];
        item?: Item | null;
      })
    | null
  > {
    const client = this.getClient(tx);
    const run = await client.ingestionRun.findFirst({
      where: this.buildRunIdWhere(scope, runId),
      include: { item: true },
    });
    if (!run) return null;
    const log = isRecord(run.executionLog) ? run.executionLog : {};
    const rawStages = Array.isArray(log.stages) ? log.stages : [];
    const toStageDate = (v: unknown): Date | null => {
      if (v instanceof Date) return v;
      if (typeof v === 'string' || typeof v === 'number') {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? null : d;
      }
      return null;
    };
    const stages: IngestionStage[] = rawStages.map((stage) => {
      const s = isRecord(stage) ? stage : {};
      return {
        id: typeof s.id === 'string' ? s.id : uuidv7(),
        ingestionRunId: run.id,
        stageName: typeof s.stageName === 'string' ? s.stageName : '',
        durationMs: typeof s.durationMs === 'number' ? s.durationMs : 0,
        success: s.success !== false,
        errorMessage:
          typeof s.errorMessage === 'string' ? s.errorMessage : null,
        outputSnapshot: s.outputSnapshot,
        leaseToken: typeof s.leaseToken === 'string' ? s.leaseToken : null,
        leaseExpiresAt: s.leaseExpiresAt ? toStageDate(s.leaseExpiresAt) : null,
        executedAt: toStageDate(s.executedAt) ?? new Date(),
      };
    });
    return { ...run, stages, reviews: parseReviewCases(run.reviewData) };
  }

  async findRunByIdempotencyKey(
    scope: IngestionScope,
    idempotencyKey: string,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun | null> {
    const client = this.getClient(tx);
    const { userId, projectId } = parseRunScope(scope);
    const spaceId = projectId || userId;
    return client.ingestionRun.findFirst({
      where: { spaceId, idempotencyKey },
    });
  }

  async updateRunStatus(
    _scope: IngestionScope,
    runId: string,
    status: IngestionStatus,
    details?: {
      itemId?: string;
      lastError?: string;
      completedAt?: Date;
      executionLog?: Prisma.InputJsonValue;
      previousStatus?: IngestionStatus;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun> {
    const client = this.getClient(tx);
    const isRetry =
      details?.previousStatus === IngestionStatus.FAILED_RETRYABLE &&
      status === IngestionStatus.PENDING;
    const isTerminal =
      status === IngestionStatus.COMPLETED ||
      status === IngestionStatus.FAILED_FINAL ||
      status === IngestionStatus.CANCELLED;
    let resolvedExecutionLog: Prisma.InputJsonValue | undefined;
    if (details?.executionLog !== undefined) {
      const rawExecutionLog: unknown = details.executionLog;
      if (isRecord(rawExecutionLog)) {
        const incomingLog = rawExecutionLog;
        const existingLog =
          (await this.resolveExecutionLog(client, runId)) ?? {};
        const mergedLog: Record<string, unknown> = {
          ...existingLog,
          ...incomingLog,
          ...(incomingLog.stages !== undefined ||
          existingLog.stages !== undefined
            ? { stages: incomingLog.stages ?? existingLog.stages }
            : {}),
        };
        if (isTerminal) this.executionLogCache.delete(runId);
        else this.setCachedExecutionLog(runId, mergedLog);
        resolvedExecutionLog = toInputJsonValue(mergedLog);
      } else {
        if (isTerminal) this.executionLogCache.delete(runId);
        resolvedExecutionLog = details.executionLog;
      }
    } else if (isTerminal) {
      this.executionLogCache.delete(runId);
    }

    return client.ingestionRun.update({
      where: { id: runId },
      data: {
        status,
        ...(details?.itemId !== undefined ? { itemId: details.itemId } : {}),
        ...(details?.lastError !== undefined
          ? { lastError: details.lastError }
          : {}),
        ...(details?.completedAt !== undefined
          ? { completedAt: details.completedAt }
          : {}),
        ...(resolvedExecutionLog !== undefined
          ? { executionLog: resolvedExecutionLog }
          : {}),
        ...(isRetry ? { attempts: { increment: 1 } } : {}),
      },
    });
  }

  async markCompleted(
    scope: IngestionScope,
    runId: string,
    itemId?: string,
    executionLog?: Prisma.InputJsonValue,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun> {
    this.executionLogCache.delete(runId);
    return this.updateRunStatus(
      scope,
      runId,
      IngestionStatus.COMPLETED,
      { itemId, completedAt: new Date(), executionLog },
      tx,
    );
  }

  async markFailed(
    scope: IngestionScope,
    runId: string,
    errorMessage: string,
    retryable = false,
    executionLog?: Prisma.InputJsonValue,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun> {
    this.executionLogCache.delete(runId);
    return this.updateRunStatus(
      scope,
      runId,
      retryable
        ? IngestionStatus.FAILED_RETRYABLE
        : IngestionStatus.FAILED_FINAL,
      {
        lastError: errorMessage,
        ...(!retryable ? { completedAt: new Date() } : {}),
        executionLog,
      },
      tx,
    );
  }

  async transitionRunStatusAtomic(
    runId: string,
    expectedStatuses: IngestionStatus[],
    newStatus: IngestionStatus,
    details?: {
      lastError?: string;
      completedAt?: Date;
      staleRunningBefore?: Date;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const client = this.getClient(tx);
    const isTerminal =
      newStatus === IngestionStatus.COMPLETED ||
      newStatus === IngestionStatus.FAILED_FINAL ||
      newStatus === IngestionStatus.CANCELLED;
    if (isTerminal || newStatus === IngestionStatus.FAILED_RETRYABLE) {
      this.executionLogCache.delete(runId);
    }
    const shouldIncrementAttempts =
      newStatus === IngestionStatus.RUNNING ||
      (newStatus === IngestionStatus.PENDING &&
        expectedStatuses.some(
          (s) =>
            s === IngestionStatus.FAILED_RETRYABLE ||
            s === IngestionStatus.FAILED_FINAL ||
            s === IngestionStatus.STALLED,
        ));
    const effectiveCompletedAt =
      details?.completedAt ?? (isTerminal ? new Date() : undefined);
    const statusWhere: Prisma.IngestionRunWhereInput =
      details?.staleRunningBefore
        ? {
            id: runId,
            OR: [
              { status: { in: expectedStatuses } },
              {
                status: IngestionStatus.RUNNING,
                updatedAt: { lt: details.staleRunningBefore },
                completedAt: null,
              },
            ],
          }
        : { id: runId, status: { in: expectedStatuses } };
    const result = await client.ingestionRun.updateMany({
      where: statusWhere,
      data: {
        status: newStatus,
        ...(shouldIncrementAttempts ? { attempts: { increment: 1 } } : {}),
        ...(details?.lastError !== undefined
          ? { lastError: details.lastError }
          : {}),
        ...(effectiveCompletedAt !== undefined
          ? { completedAt: effectiveCompletedAt }
          : {}),
      },
    });
    return result.count > 0;
  }

  async updateRunProgress(
    _scope: IngestionScope,
    runId: string,
    progress: Prisma.InputJsonValue,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = this.getClient(tx);
    let mergedProgress = progress;
    const rawProgress: unknown = progress;
    if (isRecord(rawProgress)) {
      const existingLog = (await this.resolveExecutionLog(client, runId)) ?? {};
      const nextLog: Record<string, unknown> = {
        ...existingLog,
        ...rawProgress,
        ...(rawProgress.stages !== undefined || existingLog.stages !== undefined
          ? { stages: rawProgress.stages ?? existingLog.stages }
          : {}),
      };
      this.setCachedExecutionLog(runId, nextLog);
      mergedProgress = toInputJsonValue(nextLog);
    }
    await client.ingestionRun.update({
      where: { id: runId },
      data: { executionLog: mergedProgress },
    });
  }

  async findOrphanedRuns(
    olderThan: Date,
    options?: {
      spaceId?: string;
      userId?: string;
      projectId?: string;
      limit?: number;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionRun[]> {
    const client = this.getClient(tx);
    let projectId = options?.projectId;
    let userId = options?.userId;
    if (options?.spaceId && !projectId && !userId) {
      const parsed = parseRunScope(options.spaceId);
      projectId = parsed.projectId || undefined;
      userId = parsed.userId !== 'system' ? parsed.userId : undefined;
    }
    const spaceId = projectId || userId;
    return client.ingestionRun.findMany({
      where: {
        ...(spaceId ? { spaceId } : {}),
        status: { in: [IngestionStatus.PENDING, IngestionStatus.RUNNING] },
        updatedAt: { lt: olderThan },
        completedAt: null,
      },
      orderBy: { updatedAt: 'asc' },
      take: options?.limit ?? 100,
    });
  }

  async purgeOldRuns(
    olderThanOrDays: Date | number = 7,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const olderThan =
      typeof olderThanOrDays === 'number'
        ? new Date(Date.now() - olderThanOrDays * 24 * 60 * 60 * 1000)
        : olderThanOrDays;
    const result = await this.getClient(tx).ingestionRun.deleteMany({
      where: {
        status: {
          in: [
            IngestionStatus.COMPLETED,
            IngestionStatus.FAILED_FINAL,
            IngestionStatus.CANCELLED,
          ],
        },
        completedAt: { lt: olderThan },
        OR: [
          { reviewData: { equals: Prisma.AnyNull } },
          { NOT: { reviewData: { path: ['status'], equals: 'PENDING' } } },
        ],
      },
    });
    return result.count;
  }

  // Stage Operations
  async createStage(
    ingestionRunId: string,
    data: CreateIngestionStageData,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionStage> {
    const client = this.getClient(tx);
    const stage: IngestionStage = {
      id: uuidv7(),
      ingestionRunId,
      stageName: data.stageName,
      durationMs: data.durationMs ?? 0,
      success: data.success ?? true,
      errorMessage: data.errorMessage ?? null,
      outputSnapshot: data.outputSnapshot,
      leaseToken: data.leaseToken ?? null,
      leaseExpiresAt: data.leaseExpiresAt ?? null,
      executedAt: new Date(),
    };
    try {
      const log = await this.resolveExecutionLog(client, ingestionRunId);
      if (log) {
        const stages: unknown[] = Array.isArray(log.stages)
          ? [...log.stages]
          : [];
        stages.push({
          id: stage.id,
          stageName: data.stageName,
          durationMs: data.durationMs ?? 0,
          success: data.success ?? true,
          errorMessage: data.errorMessage ?? null,
          outputSnapshot: data.outputSnapshot,
          leaseToken: data.leaseToken ?? null,
          leaseExpiresAt: data.leaseExpiresAt ?? null,
          executedAt: stage.executedAt,
        });
        const nextLog = { ...log, stages };
        this.setCachedExecutionLog(ingestionRunId, nextLog);
        await client.ingestionRun.update({
          where: { id: ingestionRunId },
          data: { executionLog: toInputJsonValue(nextLog) },
        });
      }
    } catch (err: unknown) {
      this.logger.debug(
        `Could not update executionLog for stage: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return stage;
  }

  // Review Case Operations

  async createReviewCase(
    scope: IngestionScope,
    ingestionRunId: string,
    data: CreateIngestionReviewCaseData,
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionReviewCase> {
    const client = this.getClient(tx);
    const existingRun = await client.ingestionRun
      .findUnique({
        where: { id: ingestionRunId },
        select: { createdById: true, reviewData: true },
      })
      .catch(() => null);
    let fallbackUserId = data.assignedToId || data.assignedToUserId;
    if (
      !fallbackUserId &&
      (!scope ||
        scope === 'user' ||
        scope === 'me' ||
        (typeof scope === 'object' && !scope.userId))
    ) {
      const runUserId =
        getStringField(existingRun, 'userId') ?? existingRun?.createdById;
      if (runUserId) fallbackUserId = runUserId;
    }
    const { userId, projectId } = parseRunScope(scope, fallbackUserId);
    const existingCases = parseReviewCases(existingRun?.reviewData);
    const caseId =
      existingCases.length > 0
        ? `${ingestionRunId}:${existingCases.length + 1}`
        : ingestionRunId;
    const reviewCase: IngestionReviewCase = {
      id: caseId,
      userId: userId !== 'system' ? userId : null,
      projectId,
      ingestionRunId,
      targetItemId: data.targetItemId ?? null,
      reason: data.reason,
      evidence: data.evidence,
      options: data.options,
      assignedToId: data.assignedToId ?? null,
      status: 'PENDING',
      resolution: null,
      createdAt: new Date(),
      resolvedAt: null,
    };
    const allCases = [...existingCases, reviewCase];
    const storedReviewData =
      allCases.length > 1
        ? { ...reviewCase, id: ingestionRunId, cases: allCases }
        : { ...reviewCase, cases: allCases };
    await client.ingestionRun.update({
      where: { id: ingestionRunId },
      data: { reviewData: toJsonValue(storedReviewData) },
    });
    return reviewCase;
  }

  async findReviewCases(
    scope: IngestionScope,
    options?: { status?: string; limit?: number },
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionReviewCase[]> {
    const client = this.getClient(tx);
    const { userId, projectId } = parseRunScope(scope);
    const spaceId =
      projectId || (userId && userId !== 'system' ? userId : undefined);
    const statusFilter = options?.status?.trim().toUpperCase();
    const runs = await client.ingestionRun.findMany({
      where: {
        ...(spaceId ? { spaceId } : {}),
        reviewData: statusFilter
          ? { path: ['status'], equals: statusFilter }
          : { not: Prisma.JsonNull },
      },
      take: options?.limit ?? 50,
      orderBy: { startedAt: 'desc' },
      select: { reviewData: true },
    });
    return runs
      .flatMap((r) => parseReviewCases(r.reviewData))
      .filter(
        (rc): rc is IngestionReviewCase =>
          Boolean(rc) &&
          (!statusFilter || (rc.status || '').toUpperCase() === statusFilter),
      );
  }

  private buildReviewCaseWhere(
    scope: IngestionScope | undefined,
    id: string,
  ): Prisma.IngestionRunWhereInput {
    const baseRunId = id.includes(':') ? id.split(':')[0] : id;
    const { id: _ignoredId, ...scopeFilters } = this.buildRunIdWhere(
      scope,
      baseRunId,
    );
    const idFilter: Prisma.IngestionRunWhereInput = {
      OR: [
        ...(isUUID(id) ? [{ id }] : []),
        ...(isUUID(baseRunId) ? [{ id: baseRunId }] : []),
        { reviewData: { path: ['id'], equals: id } },
      ],
    };
    return Object.keys(scopeFilters).length > 0
      ? { AND: [scopeFilters, idFilter] }
      : idFilter;
  }

  async updateReviewCaseStatus(
    scope: IngestionScope,
    id: string,
    status:
      'OPEN' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'DISMISSED' | 'RESOLVED',
    tx?: Prisma.TransactionClient,
  ): Promise<IngestionReviewCase> {
    const client = this.getClient(tx);
    const run = await client.ingestionRun.findFirst({
      where: this.buildReviewCaseWhere(scope, id),
      select: { id: true, reviewData: true },
    });
    if (!run) {
      throw new NotFoundException(
        `Review case ${id} not found in caller scope`,
      );
    }
    const existingCases = parseReviewCases(run.reviewData);
    let matchedCase: IngestionReviewCase;
    if (existingCases.length > 0) {
      const exactMatch = existingCases.find(
        (c) =>
          c.id === id ||
          (c.ingestionRunId === id && existingCases.length === 1),
      );
      if (!exactMatch) {
        throw new NotFoundException(
          `Review case ${id} not found in run ${run.id}`,
        );
      }
      matchedCase = exactMatch;
    } else {
      matchedCase = parseReviewCase(run?.reviewData) ?? {
        id,
        ingestionRunId: run.id,
        reason: '',
        status: 'PENDING',
        createdAt: new Date(),
      };
    }
    const isResolved =
      status === 'APPROVED' ||
      status === 'REJECTED' ||
      status === 'DISMISSED' ||
      status === 'RESOLVED';
    const resolvedDate = isResolved ? new Date() : null;
    const updatedReview: IngestionReviewCase = {
      ...matchedCase,
      status,
      resolvedAt: resolvedDate,
    };
    const updatedCases =
      existingCases.length > 0
        ? existingCases.map((c) =>
            c.id === id ||
            (c.ingestionRunId === id && existingCases.length === 1)
              ? { ...c, status, resolvedAt: resolvedDate }
              : c,
          )
        : [updatedReview];
    const targetRunId = run.id;
    const allResolved = updatedCases.every(
      (c) =>
        c.status === 'APPROVED' ||
        c.status === 'REJECTED' ||
        c.status === 'DISMISSED' ||
        c.status === 'RESOLVED',
    );
    const storedReviewData =
      existingCases.length > 0
        ? {
            ...updatedReview,
            status: allResolved ? status : 'PENDING',
            cases: updatedCases,
          }
        : updatedReview;
    await client.ingestionRun.update({
      where: { id: targetRunId },
      data: {
        reviewData: toJsonValue(storedReviewData),
        ...(allResolved && (status === 'APPROVED' || status === 'RESOLVED')
          ? { status: IngestionStatus.COMPLETED }
          : {}),
      },
    });
    if (allResolved) {
      this.executionLogCache.delete(targetRunId);
    }
    return updatedReview;
  }

  async findIngestionDuplicateSuspects(
    scope: IngestionScope,
    limit: number = 50,
    tx?: Prisma.TransactionClient,
  ): Promise<
    Array<{
      runId: string;
      createdItemId: string;
      targetItemId: string;
      confidence: number;
      matchReason: string;
    }>
  > {
    const client = this.getClient(tx);
    const { userId, projectId } = parseRunScope(scope);
    const spaceId =
      projectId || (userId && userId !== 'system' ? userId : undefined);
    const runs = await client.ingestionRun.findMany({
      where: {
        ...(spaceId ? { spaceId } : {}),
        itemId: { not: null },
        reviewData: { not: Prisma.JsonNull },
      },
      take: limit,
      orderBy: { startedAt: 'desc' },
      select: { id: true, itemId: true, reviewData: true },
    });
    const suspects: Array<{
      runId: string;
      createdItemId: string;
      targetItemId: string;
      confidence: number;
      matchReason: string;
    }> = [];
    for (const run of runs) {
      const cases = parseReviewCases(run.reviewData);
      for (const rd of cases) {
        if (
          rd?.targetItemId &&
          run.itemId &&
          rd.status !== 'RESOLVED' &&
          rd.status !== 'DISMISSED'
        ) {
          suspects.push({
            runId: run.id,
            createdItemId: run.itemId,
            targetItemId: rd.targetItemId,
            confidence: getNumberField(rd.evidence, 'confidence') ?? 0.85,
            matchReason:
              getStringField(rd.evidence, 'matchReason') ?? 'PROBABLE_MATCH',
          });
        }
      }
    }
    return suspects;
  }

  async resolveReviewCasesForItems(
    itemIds: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!itemIds || itemIds.length === 0) return;
    const client = this.getClient(tx);
    const resolvedAt = new Date().toISOString();
    if (typeof client.ingestionRun?.findMany === 'function') {
      const matchingRuns = await client.ingestionRun.findMany({
        where: {
          OR: [
            { itemId: { in: itemIds } },
            ...itemIds.map((itemId) => ({
              reviewData: { path: ['targetItemId'], equals: itemId },
            })),
            ...itemIds.map((itemId) => ({
              reviewData: {
                path: ['cases'],
                array_contains: [{ targetItemId: itemId }],
              },
            })),
          ],
          reviewData: { not: Prisma.JsonNull },
        },
        select: { id: true, reviewData: true },
      });
      const updateOps = matchingRuns.flatMap((run) => {
        const existingReviewData = isRecord(run.reviewData)
          ? run.reviewData
          : {};
        const currentStatus = (
          toSafeString(existingReviewData.status) || 'PENDING'
        ).toUpperCase();
        if (currentStatus !== 'OPEN' && currentStatus !== 'PENDING') return [];
        const existingCases = parseReviewCases(run.reviewData);
        const updatedCases = existingCases.map((c) =>
          !c.targetItemId || itemIds.includes(c.targetItemId)
            ? {
                ...c,
                status: 'RESOLVED' as const,
                resolvedAt: new Date(resolvedAt),
              }
            : c,
        );
        const allCasesResolved =
          updatedCases.length === 0 ||
          updatedCases.every((c) => {
            const st = (c.status || '').toUpperCase();
            return st !== 'OPEN' && st !== 'PENDING';
          });
        return [
          client.ingestionRun.update({
            where: { id: run.id },
            data: {
              reviewData: toJsonValue({
                ...existingReviewData,
                status: allCasesResolved ? 'RESOLVED' : currentStatus,
                ...(allCasesResolved ? { resolvedAt } : {}),
                ...(updatedCases.length > 0 ? { cases: updatedCases } : {}),
              }),
            },
          }),
        ];
      });
      if (updateOps.length > 0) await Promise.all(updateOps);
      return;
    }
  }
  async createCapturePreview(
    data: Prisma.CapturePreviewUncheckedCreateInput,
    tx?: Prisma.TransactionClient,
  ) {
    return this.getClient(tx).capturePreview.create({
      data,
    });
  }

  async findCapturePreviewByTokenHash(
    tokenHash: string,
    tx?: Prisma.TransactionClient,
  ) {
    return this.getClient(tx).capturePreview.findUnique({
      where: { tokenHash },
    });
  }

  async claimCapturePreview(
    tokenHash: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const res = await this.getClient(tx).capturePreview.updateMany({
      where: { tokenHash, claimedAt: null },
      data: { claimedAt: new Date() },
    });
    return res.count;
  }

  async releaseCapturePreview(
    tokenHash: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const res = await this.getClient(tx).capturePreview.updateMany({
      where: { tokenHash },
      data: { claimedAt: null },
    });
    return res.count;
  }

  async findExpiredCapturePreviews(
    olderThan: Date = new Date(),
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    if (!client.capturePreview?.findMany) return [];
    return client.capturePreview.findMany({
      where: { expiresAt: { lt: olderThan } },
      take: 200,
      select: {
        id: true,
        spaceId: true,
        claimedAt: true,
        canonicalMetadata: true,
      },
    });
  }

  async deleteExpiredCapturePreviews(
    olderThan: Date = new Date(),
    ids?: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const res = await this.getClient(tx).capturePreview.deleteMany({
      where: {
        ...(Array.isArray(ids) && ids.length > 0 ? { id: { in: ids } } : {}),
        expiresAt: { lt: olderThan },
      },
    });
    return res.count;
  }
}

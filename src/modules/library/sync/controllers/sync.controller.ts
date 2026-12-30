import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  SyncVersionResponseDto,
  SyncChangesResponseDto,
  SyncTombstonesResponseDto,
  SyncDiagnosticsResponseDto,
} from '@/modules/library/sync/dto/sync-response.dto';
import {
  Controller,
  HttpException,
  HttpStatus,
  Get,
  Query,
  Param,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  NoProjectContext,
  OperatorGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  TransactionService,
  compactLibraryChanges,
} from '@/modules/library/sync/services/transaction.service';
import { ResilienceRegistryService } from '@/modules/library/core/resilience/resilience-registry.service';
import { OutboxWorker } from '@/modules/library/sync/services/outbox.worker';
import { OutboxMetrics } from '@/modules/library/sync/services/outbox-metrics.service';
import { SyncQueryDto } from '@/modules/library/sync/dto/sync.dto';
import {
  getStringField,
  isRecord,
  resolveProjectSpaceId,
} from '@/modules/library/core';

export { SyncQueryDto };

const PERSONAL_STATE_FIELDS_IN_ITEM_PAYLOAD = [
  'isStarred',
  'starred',
  'isRead',
  'readStatus',
  'rating',
  'currentPage',
  'lastReadPage',
  'scrollPosition',
  'lastOpenedAt',
  'lastReadAt',
  'isMyPublication',
] as const;

function stripCrossUserItemState(
  data: unknown,
  changeUserId: string | null | undefined,
  requestingUserId: string,
  entityType: string | null | undefined,
  projectId?: string,
): unknown {
  if (
    !projectId ||
    !isRecord(data) ||
    entityType?.toLowerCase() !== 'item' ||
    (changeUserId && changeUserId === requestingUserId)
  ) {
    return data;
  }
  const clone: Record<string, unknown> = { ...data };
  for (const field of PERSONAL_STATE_FIELDS_IN_ITEM_PAYLOAD) {
    delete clone[field];
  }
  return clone;
}

function parseSafeBigInt(val?: string): bigint | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  try {
    return BigInt(trimmed);
  } catch {
    return undefined;
  }
}

@ApiTags('Library Sync')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/sync')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class SyncController {
  constructor(
    private readonly transactionService: TransactionService,
    @Optional()
    private readonly resilienceRegistry?: ResilienceRegistryService,
    @Optional()
    private readonly outboxWorker?: OutboxWorker,
    @Optional()
    private readonly outboxMetrics?: OutboxMetrics,
  ) {}

  private resolveProjectId(
    userId: string,
    routeProjectId?: string,
    queryProjectId?: string,
  ): string | undefined {
    return resolveProjectSpaceId(routeProjectId ?? queryProjectId, userId);
  }

  @Get('version')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get current sync sequence version of the library',
    description:
      'Returns the latest monotonic library version sequence for optimistic concurrency or sync checkpoints.',
  })
  @ApiEnvelopeResponse(SyncVersionResponseDto)
  async getSyncVersion(
    @CurrentUser('id') userId: string,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const projectId = this.resolveProjectId(
      userId,
      routeProjectId,
      queryProjectId,
    );
    const scope = projectId ? { spaceId: projectId } : { userId };
    const latestSeq = await this.transactionService.getLatestSequence(scope);

    return {
      version: latestSeq.toString(),
      spaceType: projectId ? 'project' : 'personal',
      spaceId: projectId ?? userId,
    };
  }

  @Get('changes')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get incremental library changes since a given sequence (CDC)',
    description:
      'Fetches changed entities (Item, Collection, Tag, Attachment, Note) since the specified sequence for client cache reconciliation.',
  })
  @ApiEnvelopeResponse(SyncChangesResponseDto)
  async getChanges(
    @CurrentUser('id') userId: string,
    @Query() query: SyncQueryDto,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const projectId = this.resolveProjectId(
      userId,
      routeProjectId,
      queryProjectId,
    );
    const scope = projectId ? { spaceId: projectId, userId } : { userId };
    const sinceSeq = parseSafeBigInt(query.since) ?? 0n;
    const limit = query.limit ?? 100;

    const [minRetainedSeq, changes] = await Promise.all([
      sinceSeq > 0n
        ? (this.transactionService.getMinRetainedSequence?.(scope) ??
          Promise.resolve(undefined))
        : Promise.resolve(undefined),
      this.transactionService.getChangesSince(scope, sinceSeq, limit + 1),
    ]);

    if (minRetainedSeq && sinceSeq > 0n && sinceSeq < minRetainedSeq - 1n) {
      throw new HttpException(
        {
          statusCode: HttpStatus.GONE,
          error: 'Gone',
          code: 'SYNC_RESET_REQUIRED',
          message:
            'Client sync cursor is older than retention period. Full library re-seed required.',
          minRetainedSequence: minRetainedSeq.toString(),
        },
        HttpStatus.GONE,
      );
    }

    const hasMore = changes.length > limit;
    const windowChanges = changes.slice(0, limit);
    const rawPaged = projectId
      ? windowChanges.filter((c) => {
          const typeLower = c.entityType?.toLowerCase();
          if (typeLower === 'state' || typeLower === 'attachmentreadingstate') {
            const cActor = getStringField(c, 'userId') ?? c.actorId;
            return !cActor || cActor === userId;
          }
          return true;
        })
      : windowChanges;
    const highWaterMarkSeq =
      windowChanges.length > 0
        ? windowChanges[windowChanges.length - 1].seq
        : sinceSeq;
    const pagedChanges =
      query.compact !== false ? compactLibraryChanges(rawPaged) : rawPaged;

    return {
      since: sinceSeq.toString(),
      count: pagedChanges.length,
      compacted: query.compact !== false,
      hasMore,
      nextCursor: hasMore ? highWaterMarkSeq.toString() : null,
      changes: pagedChanges.map((c) => {
        const cUserId = getStringField(c, 'userId');
        const cProjectId = getStringField(c, 'projectId');
        const cSpaceId = getStringField(c, 'spaceId');
        const effectiveUserId = cUserId ?? c.actorId ?? null;
        const effectiveProjectId =
          cProjectId ??
          (projectId ||
            (cSpaceId && cSpaceId !== effectiveUserId ? cSpaceId : null));
        return {
          id: c.id,
          seq: c.seq.toString(),
          userId: effectiveUserId,
          projectId: effectiveProjectId,
          entityType: c.entityType,
          entityId: c.entityId,
          action: c.action,
          version: c.version,
          data: stripCrossUserItemState(
            c.data,
            effectiveUserId,
            userId,
            c.entityType,
            projectId,
          ),
          createdAt: c.createdAt,
        };
      }),
    };
  }

  @Get('tombstones')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get deleted entity tombstones since a given sequence',
    description:
      'Fetches purged/deleted entity markers so offline-first clients can purge local cache.',
  })
  @ApiEnvelopeResponse(SyncTombstonesResponseDto)
  async getTombstones(
    @CurrentUser('id') userId: string,
    @Query() query: SyncQueryDto,
    @Param('spaceId') routeProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const projectId = this.resolveProjectId(
      userId,
      routeProjectId,
      queryProjectId,
    );
    const scope = projectId ? { spaceId: projectId, userId } : { userId };
    const sinceSeq = parseSafeBigInt(query.since);
    const limit = query.limit ?? 100;

    const [minRetainedTombSeq, tombstones] = await Promise.all([
      sinceSeq !== undefined && sinceSeq > 0n
        ? (this.transactionService.getMinRetainedSequence?.(scope) ??
          Promise.resolve(undefined))
        : Promise.resolve(undefined),
      this.transactionService.getTombstonesSince(scope, sinceSeq, limit + 1),
    ]);

    if (
      minRetainedTombSeq &&
      sinceSeq !== undefined &&
      sinceSeq > 0n &&
      sinceSeq < minRetainedTombSeq - 1n
    ) {
      throw new HttpException(
        {
          statusCode: HttpStatus.GONE,
          error: 'Gone',
          code: 'SYNC_RESET_REQUIRED',
          message:
            'Client sync cursor is older than retention period. Full library re-seed required.',
          minRetainedSequence: minRetainedTombSeq.toString(),
        },
        HttpStatus.GONE,
      );
    }

    const hasMore = tombstones.length > limit;
    const pagedTombstones = hasMore ? tombstones.slice(0, limit) : tombstones;
    const highWaterMarkSeq =
      pagedTombstones.length > 0
        ? pagedTombstones[pagedTombstones.length - 1].seq
        : (sinceSeq ?? 0n);

    return {
      since: sinceSeq !== undefined ? sinceSeq.toString() : '0',
      count: pagedTombstones.length,
      hasMore,
      nextCursor: hasMore ? highWaterMarkSeq.toString() : null,
      tombstones: pagedTombstones.map((t) => {
        const tUserId = getStringField(t, 'userId');
        const tProjectId = getStringField(t, 'projectId');
        const tSpaceId = getStringField(t, 'spaceId');
        const effectiveUserId = tUserId ?? t.deletedById ?? null;
        const effectiveProjectId =
          tProjectId ??
          (projectId ||
            (tSpaceId && tSpaceId !== effectiveUserId ? tSpaceId : null));
        return {
          id: t.id,
          seq: t.seq.toString(),
          userId: effectiveUserId,
          projectId: effectiveProjectId,
          entityType: t.entityType,
          entityId: t.entityId,
          deletedById: t.deletedById,
          deletedAt: t.deletedAt,
        };
      }),
    };
  }

  @Get('diagnostics')
  @UseGuards(OperatorGuard)
  @NoProjectContext()
  @ApiOperation({
    summary: 'Library Subsystem Diagnostics & Observability',
    description:
      'Returns real-time telemetry including Circuit Breaker states, Outbox worker status, and metrics.',
  })
  @ApiEnvelopeResponse(SyncDiagnosticsResponseDto)
  getDiagnostics() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      resilience: this.resilienceRegistry?.getAllBreakerStatuses() ?? {},
      outbox: {
        workerId: this.outboxWorker?.getWorkerId() ?? 'disabled',
        metrics: {
          dispatches:
            this.outboxMetrics?.getCounter('outbox_dispatched_total') ||
            this.outboxMetrics?.getCounter('outbox.dispatch.total') ||
            0,
          ...(this.outboxMetrics?.getSnapshot?.() ?? {}),
        },
      },
    };
  }
}

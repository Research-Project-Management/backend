/**
 * modules/pages/docstore/controllers/doc-sync.controller.ts
 * Domain controller exposing incremental Yjs-to-Docstore flush/sync barriers for compilation.
 */

import {
  Controller,
  Post,
  Param,
  Body,
  HttpStatus,
  HttpCode,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ApiEnvelopeResponse, PrismaService, isUuid } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  getRecordSpaceId,
  resolveActiveProjectId,
  resolveProjectIdByEntityId,
} from '@/modules/pages/core';
import { DocstoreService } from '../docstore.service';
import {
  DocSyncIncrementalResponseDto,
  SpaceUpdaterFlushResponseDto,
} from '../dto/doc-sync-response.dto';
import { ScopeRepository } from '../repositories/scope.repository';

@ApiTags('Pages - Documents')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_READ)
export class DocSyncController {
  private readonly liveCollab: LiveCollaborationPort;

  constructor(
    private readonly docstoreService: DocstoreService,
    private readonly pageScopeRepo: ScopeRepository,
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
  ) {
    this.liveCollab = liveCollab ?? NOOP_LIVE_COLLABORATION;
  }

  @Post('spaces/:spaceId/pages/docs/:rootPageId/sync-incremental')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Incrementally sync Yjs live sessions to Docstore' })
  @ApiEnvelopeResponse(DocSyncIncrementalResponseDto)
  async syncIncremental(
    @Param('rootPageId') rootPageId: string,
    @Body() body: { dirtyFileIds?: string[]; forceAll?: boolean },
    @ResolvedSpace() project?: string | { id: string } | null,
  ) {
    const effectiveTargetId = rootPageId;
    if (!effectiveTargetId || !isUuid(effectiveTargetId)) {
      throw new BadRequestException(
        'A valid UUID is required for sync-incremental',
      );
    }
    const activeProjectId = resolveActiveProjectId(project);
    const doc = activeProjectId
      ? await this.pageScopeRepo.findDocInProject(
          activeProjectId,
          effectiveTargetId,
        )
      : null;
    const projectId =
      getRecordSpaceId(doc) ||
      activeProjectId ||
      (await resolveProjectIdByEntityId(this.prisma, effectiveTargetId));
    if (!projectId) {
      throw new NotFoundException(
        `Document/project ${effectiveTargetId} not found`,
      );
    }

    const targetPageId =
      (doc as { pageId?: string | null } | null)?.pageId ||
      (rootPageId && isUuid(rootPageId) && rootPageId !== projectId
        ? rootPageId
        : undefined);
    const requested = (body?.dirtyFileIds || []).filter((id) => isUuid(id));
    const allDocs = await this.docstoreService.getAllDocs(
      projectId,
      targetPageId,
    );
    const docs = body?.forceAll
      ? allDocs
      : allDocs.filter((d) => Boolean(d.id) && requested.includes(d.id!));
    const docIds = docs
      .map((d) => d.id)
      .filter((id): id is string => Boolean(id));

    const flushedLive = await this.liveCollab.flushDocs(projectId, docIds);

    if (this.eventEmitter) {
      this.eventEmitter.emit('pages.project.event', {
        projectId,
        event: 'compiler:sync',
        payload: {
          rootPageId,
          dirtyFileIds: docIds,
          timestamp: Date.now(),
        },
      });
    }

    return {
      synced: docIds,
      total: docIds.length,
      rootPageId,
      projectId,
      flushedLiveSessions: flushedLive,
      rejected: requested.filter((id) => !docIds.includes(id)),
    };
  }

  @Post('spaces/:spaceId/pages/updater/flush')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Flush all active live collaboration sessions in space',
  })
  @ApiEnvelopeResponse(SpaceUpdaterFlushResponseDto)
  async flushProject(
    @Param('spaceId') routeSpaceId: string,
    @ResolvedSpace() resolvedSpace?: string | { id?: string },
  ) {
    const spaceId =
      (typeof resolvedSpace === 'string' ? resolvedSpace : resolvedSpace?.id) ||
      routeSpaceId;
    const startedAt = Date.now();
    const flushed = await this.liveCollab.flushDocs(spaceId, []);
    return {
      spaceId,
      flushedDocs: flushed.length,
      flushedDocsCount: flushed.length,
      flushedDocIds: flushed,
      docIds: flushed,
      skippedDocIds: [],
      errors: [],
      durationMs: Date.now() - startedAt,
      timestamp: Date.now(),
    };
  }
}

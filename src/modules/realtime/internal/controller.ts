import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  type ExternalTextSyncPolicy,
  LiveCollaborationPort,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { assertNever } from '../channels/pages/yjs/util';
import { REALTIME_NAMESPACES } from '../core/config';
import { RealtimeFacade } from '../realtime.facade';
import { RealtimeInternalAuthGuard } from './auth';
import {
  ApplyExternalTextInternalDto,
  EvictDocInternalDto,
  type ExternalTextSyncPolicyDto,
  FlushDocsInternalDto,
  PresenceQueryInternalDto,
  ResolveRelativeRangeInternalDto,
  ResolveRelativeRangesBatchInternalDto,
} from './dto';

function toDomainSyncPolicy(
  dto: ExternalTextSyncPolicyDto,
): ExternalTextSyncPolicy {
  switch (dto.mode) {
    case 'rebase':
      return { mode: 'rebase', baseText: dto.baseText ?? '' };
    case 'overwrite':
      return { mode: 'overwrite', reason: dto.reason ?? 'rest-force' };
    default:
      return assertNever(dto.mode);
  }
}

@Controller()
export class RealtimeControlController {
  constructor(
    private readonly liveCollab: LiveCollaborationPort,
    private readonly facade: RealtimeFacade,
  ) {}

  @Get()
  public getStatus() {
    return {
      ...this.facade.getStats(),
      service: 'flux-realtime',
      namespaces: Object.values(REALTIME_NAMESPACES),
    };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Post('internal/realtime/flush')
  @HttpCode(HttpStatus.OK)
  public async flushDocs(@Body() dto: FlushDocsInternalDto) {
    const flushedDocIds = await this.liveCollab.flushDocs(
      dto.projectId,
      dto.docIds ?? [],
    );
    return { flushedDocIds };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Post('internal/realtime/apply-text')
  @HttpCode(HttpStatus.OK)
  public async applyExternalText(@Body() dto: ApplyExternalTextInternalDto) {
    const active = await this.liveCollab.applyExternalText(
      dto.projectId,
      dto.docId,
      dto.text,
      toDomainSyncPolicy(dto.policy),
    );
    return { active };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Post('internal/realtime/resolve-range')
  @HttpCode(HttpStatus.OK)
  public async resolveRelativeRange(
    @Body() dto: ResolveRelativeRangeInternalDto,
  ) {
    const anchorStart = new Uint8Array(
      Buffer.from(dto.anchorStartBase64, 'base64'),
    );
    const anchorEnd = dto.anchorEndBase64
      ? new Uint8Array(Buffer.from(dto.anchorEndBase64, 'base64'))
      : null;
    const range = await this.liveCollab.resolveRelativeRange(
      dto.projectId,
      dto.docId,
      anchorStart,
      anchorEnd,
      dto.targetText,
    );
    return { range };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Post('internal/realtime/resolve-ranges-batch')
  @HttpCode(HttpStatus.OK)
  public async resolveRelativeRangesBatch(
    @Body() dto: ResolveRelativeRangesBatchInternalDto,
  ) {
    const map = await this.liveCollab.resolveRelativeRangesBatch(
      dto.projectId,
      dto.docId,
      dto.items ?? [],
      dto.targetText,
    );
    return { ranges: Object.fromEntries(map.entries()) };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Post('internal/realtime/evict-doc')
  @HttpCode(HttpStatus.OK)
  public async evictDoc(@Body() dto: EvictDocInternalDto) {
    await this.liveCollab.evictDoc(dto.projectId, dto.docId);
    return { evicted: true };
  }

  @UseGuards(RealtimeInternalAuthGuard)
  @Get('internal/realtime/presence')
  public async getPresence(@Query() query: PresenceQueryInternalDto) {
    const docId = query.docId?.trim() || null;
    const users = await this.liveCollab.getPresence(query.projectId, docId);
    return { users };
  }
}

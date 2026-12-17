import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiProduces,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { ApiEnvelopeResponse, BypassEnvelope } from '@/core';
import {
  CurrentUser,
  JwtAuthGuard,
  Public,
  VerifiedEmailGuard,
} from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { AI_ENGINE_PORT } from '../../ai.constant';
import type { IAiEnginePort } from '../../engine/engine.port';
import { isSafeResolvedExternalUrl } from '../domain/url.validator';
import {
  QueryDto,
  ResumeDto,
  RevertTurnDto,
  RewindThreadDto,
} from '../dto/query.dto';
import {
  AiAgentListResponseDto,
  AiHealthResponseDto,
  AiModelListResponseDto,
  ByokTestResponseDto,
  CancelThreadResponseDto,
  ChatExecuteResponseDto,
  ChatResumeResponseDto,
  ThreadCheckpointsResponseDto,
  ThreadRewindResponseDto,
  ThreadStateResponseDto,
  TurnRevertResponseDto,
} from '../dto/chat-response.dto';
import { ChatSuccessResponseDto } from '../dto/session-response.dto';
import { ChatService } from '../services/chat.service';
import { SessionService } from '../services/session.service';
import { ThreadService } from '../services/thread.service';

@ApiTags('AI - Chat')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly threadService: ThreadService,
    private readonly sessionService: SessionService,
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
  ) {}

  @Public()
  @Get('health')
  @ApiEnvelopeResponse(AiHealthResponseDto)
  @ApiOperation({ summary: 'AI service health check' })
  async health(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.engine.health();
    const publicStatus: 'ok' | 'degraded' =
      status.status === 'ok' ? 'ok' : 'degraded';
    if (publicStatus !== 'ok') {
      reply.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: publicStatus };
  }

  @Get('agents')
  @ApiEnvelopeResponse(AiAgentListResponseDto)
  @ApiOperation({ summary: 'List registered specialist AI agents' })
  async listAgents() {
    const agents = await this.engine.listAgents();
    return { agents };
  }

  @Get('models')
  @ApiEnvelopeResponse(AiModelListResponseDto)
  @ApiOperation({ summary: 'List platform-managed LLM Model Catalog options' })
  async listModels() {
    const models = await this.engine.listModels();
    return { models };
  }

  @Post('byok/test')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ByokTestResponseDto)
  @ApiOperation({
    summary: 'Pre-flight test a personal BYOK API key and model',
  })
  async testByokConnection(
    @Body()
    body: {
      apiKey?: string;
      baseUrl?: string;
      model?: string;
    },
  ): Promise<{
    ok: boolean;
    code?: string;
    message: string;
    latencyMs?: number;
  }> {
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    const baseUrl =
      typeof body?.baseUrl === 'string' ? body.baseUrl.trim() : '';
    const model = typeof body?.model === 'string' ? body.model.trim() : '';

    if (!apiKey || !baseUrl || !model) {
      return {
        ok: false,
        code: 'byok_bad_request',
        message: 'API key, base URL, and model are required to test.',
      };
    }
    if (!(await isSafeResolvedExternalUrl(baseUrl, { httpsOnly: true }))) {
      return {
        ok: false,
        code: 'byok_bad_request',
        message: 'Base URL must be a valid public https:// endpoint.',
      };
    }

    const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        }),
        signal: controller.signal,
        redirect: 'manual',
      });

      if (res.status >= 300 && res.status < 400) {
        // Never follow redirects: they could point at internal hosts.
        return {
          ok: false,
          code: 'byok_connection_error',
          message: 'Could not reach the endpoint. Check the Base URL.',
        };
      }

      const latencyMs = Date.now() - started;
      if (res.ok) {
        return {
          ok: true,
          message: `Connection verified (${latencyMs} ms).`,
          latencyMs,
        };
      }

      const rawText = (await res.text().catch(() => '')).slice(0, 400);
      const lower = rawText.toLowerCase();
      if (res.status === 401) {
        return {
          ok: false,
          code: 'byok_invalid_key',
          message:
            'API key was rejected (401). Check for typos or generate a new key.',
        };
      }
      if (
        res.status === 402 ||
        lower.includes('insufficient_quota') ||
        lower.includes('credit_balance') ||
        lower.includes('out of credits')
      ) {
        return {
          ok: false,
          code: 'byok_insufficient_quota',
          message: 'Account has run out of credits or hit its spending limit.',
        };
      }
      if (res.status === 403) {
        return {
          ok: false,
          code: 'byok_permission_denied',
          message: 'API key does not have permission for this model (403).',
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          code: 'byok_invalid_model',
          message: `Model "${model}" or endpoint was not found (404).`,
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          code: 'upstream_rate_limited',
          message: 'Provider rate limit reached (429). Try again shortly.',
        };
      }
      return {
        ok: false,
        code: 'byok_bad_request',
        message: `Provider rejected request (HTTP ${res.status}). Check model ID and endpoint.`,
      };
    } catch (_err) {
      // Timeouts and network errors share one response so the endpoint cannot
      // be used to probe network topology.
      return {
        ok: false,
        code: 'byok_connection_error',
        message: 'Could not reach the endpoint. Check the Base URL.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  @Post('chat')
  @UseGuards(VerifiedEmailGuard)
  @BypassEnvelope()
  @ApiProduces('text/event-stream')
  @ApiOperation({ summary: 'Stream unified AI execution via SSE' })
  async stream(
    @CurrentUser('id') userId: string,
    @Body() dto: QueryDto,
    @Res() reply: FastifyReply,
    @Headers('authorization') authorization?: string,
  ) {
    return this.chatService.stream(userId, dto, reply, authorization);
  }

  @Post('chat/sync')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ChatExecuteResponseDto)
  @ApiOperation({ summary: 'Synchronous unified AI execution' })
  async execute(
    @CurrentUser('id') userId: string,
    @Body() dto: QueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.chatService.execute(userId, dto, authorization);
  }

  @Post('chat/resume')
  @UseGuards(VerifiedEmailGuard)
  @BypassEnvelope()
  @ApiProduces('text/event-stream')
  @ApiOperation({ summary: 'Resume interrupted HITL run via SSE' })
  async resumeStream(
    @CurrentUser('id') userId: string,
    @Body() dto: ResumeDto,
    @Res() reply: FastifyReply,
    @Headers('authorization') authorization?: string,
  ) {
    return this.chatService.resumeStream(userId, dto, reply, authorization);
  }

  @Post('chat/resume/sync')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ChatResumeResponseDto)
  @ApiOperation({ summary: 'Resume interrupted HITL run synchronously' })
  async resumeSync(
    @CurrentUser('id') userId: string,
    @Body() dto: ResumeDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.chatService.resumeSync(userId, dto, authorization);
  }

  @Get('chat/:chatId/state')
  @ApiEnvelopeResponse(ThreadStateResponseDto)
  @ApiOperation({
    summary: 'Get active run state and sequence cursor for an AI chat thread',
  })
  async getThreadState(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.threadService.getThreadState(userId, chatId, spaceId);
  }

  @Get('chat/:chatId/events')
  @BypassEnvelope()
  @ApiProduces('text/event-stream')
  @ApiOperation({
    summary: 'Attach to an active or recently settled AI run stream via SSE',
  })
  async followEvents(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Res() reply: FastifyReply,
    @Query('spaceId') spaceId?: string,
    @Query('afterSeq') afterSeq?: string,
    @Headers('last-event-id') lastEventId?: string,
  ) {
    const parsedAfter =
      afterSeq && /^\d+$/.test(afterSeq) ? Number.parseInt(afterSeq, 10) : 0;
    return this.threadService.followEvents(userId, chatId, reply, {
      spaceId,
      afterSeq: parsedAfter,
      lastEventId,
    });
  }

  @Post('chat/:chatId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(CancelThreadResponseDto)
  @ApiOperation({ summary: 'Cancel an active AI generation stream' })
  async cancel(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.threadService.cancel(userId, chatId, spaceId);
  }

  @Post('turns/:traceId/revert')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(TurnRevertResponseDto)
  @ApiOperation({ summary: 'Revert mutations recorded for an AI turn' })
  async revertTurn(
    @CurrentUser('id') userId: string,
    @Param('traceId') traceId: string,
    @Query('spaceId') spaceId?: string,
    @Body() dto?: RevertTurnDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.threadService.revertTurn(
      userId,
      traceId,
      spaceId,
      authorization,
      dto?.entityIds,
    );
  }

  @Get('chat/:chatId/checkpoints')
  @ApiEnvelopeResponse(ThreadCheckpointsResponseDto)
  @ApiOperation({ summary: 'List LangGraph checkpoints for an AI chat thread' })
  async listCheckpoints(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Query('spaceId') spaceId?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit
      ? Math.min(100, Math.max(1, Number(limit) || 20))
      : undefined;
    return this.threadService.listCheckpoints(
      userId,
      chatId,
      spaceId,
      parsedLimit,
    );
  }

  @Post('chat/:chatId/rewind')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ThreadRewindResponseDto)
  @ApiOperation({
    summary:
      'Rewind AI chat thread to a prior checkpoint and undo turn effects',
  })
  async rewindThread(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Body() dto: RewindThreadDto,
    @Query('spaceId') spaceId?: string,
    @Headers('authorization') authorization?: string,
  ) {
    return this.threadService.rewindThread(
      userId,
      chatId,
      dto.checkpointId,
      spaceId,
      authorization,
      dto.revertTraceIds,
    );
  }

  @Delete('memory/:spaceId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.AI_EXECUTE)
  @ApiEnvelopeResponse(ChatSuccessResponseDto)
  @ApiOperation({ summary: 'Clear AI chat memory for user in space' })
  async clearMemory(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    return this.sessionService.clearMemory(userId, spaceId);
  }
}

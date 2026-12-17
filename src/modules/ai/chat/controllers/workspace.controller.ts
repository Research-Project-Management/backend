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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  CurrentUser,
  JwtAuthGuard,
  VerifiedEmailGuard,
} from '@/modules/identity/auth';
import { SpaceAccessService } from '../../access/services/space.service';
import { AI_ENGINE_PORT } from '../../ai.constant';
import type { IAiEnginePort } from '../../engine/engine.port';
import { QueryDto, ResumeDto, UpsertMemoryDto } from '../dto/query.dto';
import {
  MemoryClearResponseDto,
  MemoryDeleteResponseDto,
  MemoryEntryResponseDto,
  MemoryListResponseDto,
  ModelCallRecordResponseDto,
  RunAcceptedResponseDto,
  SlashCommandListResponseDto,
} from '../dto/workspace-response.dto';
import { ChatService } from '../services/chat.service';

@ApiTags('AI - Workspace')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai')
@UseGuards(JwtAuthGuard)
export class WorkspaceController {
  constructor(
    private readonly spaceAccess: SpaceAccessService,
    private readonly chatService: ChatService,
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
  ) {}

  @Get('commands')
  @ApiEnvelopeResponse(SlashCommandListResponseDto)
  @ApiOperation({ summary: 'List supported slash commands for AI Composer' })
  async listCommands() {
    const commands = await this.engine.listCommands();
    return { commands };
  }

  @Get('memory')
  @ApiEnvelopeResponse(MemoryListResponseDto)
  @ApiOperation({ summary: 'List workspace memory preferences for a space' })
  async listMemory(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.listSpaceMemory(scope.spaceId);
  }

  @Put('memory/:key')
  @UseGuards(VerifiedEmailGuard)
  @ApiEnvelopeResponse(MemoryEntryResponseDto)
  @ApiOperation({ summary: 'Upsert one workspace memory preference' })
  async upsertMemory(
    @CurrentUser('id') userId: string,
    @Param('key') key: string,
    @Body() dto: UpsertMemoryDto,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.upsertSpaceMemory(scope.spaceId, key, dto.value);
  }

  @Delete('memory/keys/:key')
  @UseGuards(VerifiedEmailGuard)
  @ApiEnvelopeResponse(MemoryDeleteResponseDto)
  @ApiOperation({ summary: 'Delete one workspace memory preference by key' })
  async deleteMemoryKey(
    @CurrentUser('id') userId: string,
    @Param('key') key: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.deleteSpaceMemory(scope.spaceId, key);
  }

  @Delete('memory/keys')
  @UseGuards(VerifiedEmailGuard)
  @ApiEnvelopeResponse(MemoryClearResponseDto)
  @ApiOperation({
    summary: 'Clear all workspace memory preferences in a space',
  })
  async clearMemoryKeys(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.clearSpaceMemory(scope.spaceId);
  }

  @Get('traces/:traceId/audit')
  @ApiEnvelopeResponse(ModelCallRecordResponseDto, { isArray: true })
  @ApiOperation({
    summary: 'Inspect model-visible prompt and token audit records for a trace',
  })
  async getTraceAudit(
    @CurrentUser('id') userId: string,
    @Param('traceId') traceId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.getTraceAudit(scope.spaceId, traceId);
  }

  @Post('chat/:chatId/runs')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiEnvelopeResponse(RunAcceptedResponseDto, { status: HttpStatus.ACCEPTED })
  @ApiOperation({
    summary: 'Start a detached AI background run with Idempotency-Key support',
  })
  async startRun(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Body() dto: QueryDto,
    @Headers('authorization') authorization?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const engineRequest = await this.chatService.prepareDetachedStartRun(
      userId,
      chatId,
      dto,
      authorization,
    );
    return this.engine.startRun(chatId, engineRequest, idempotencyKey);
  }

  @Post('chat/:chatId/runs/resume')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiEnvelopeResponse(RunAcceptedResponseDto, { status: HttpStatus.ACCEPTED })
  @ApiOperation({
    summary: 'Resume a HITL run in the background with Idempotency-Key support',
  })
  async resumeRun(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Body() dto: ResumeDto,
    @Headers('authorization') authorization?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const engineRequest = await this.chatService.prepareResumeTurn(
      userId,
      { ...dto, chatId },
      authorization,
    );
    return this.engine.resumeRun(chatId, engineRequest, idempotencyKey);
  }
}

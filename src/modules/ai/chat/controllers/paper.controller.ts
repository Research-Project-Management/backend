import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
  VerifiedEmailGuard,
} from '@/modules/identity/auth';
import { ChatExecuteResponseDto } from '../dto/chat-response.dto';
import { QueryDto } from '../dto/query.dto';
import { PaperChatService } from '../services/paper.service';

@ApiTags('AI - Paper Q&A')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai')
@UseGuards(JwtAuthGuard)
export class PaperController {
  constructor(private readonly paperChatService: PaperChatService) {}

  @Post('papers/:paperId/chat')
  @UseGuards(VerifiedEmailGuard)
  @BypassEnvelope()
  @ApiProduces('text/event-stream')
  @ApiOperation({ summary: 'Stream paper/file-scoped RAG responses via SSE' })
  async streamPaper(
    @CurrentUser('id') userId: string,
    @Param('paperId') paperId: string,
    @Body() dto: QueryDto,
    @Res() reply: FastifyReply,
    @Headers('authorization') authorization?: string,
  ) {
    return this.paperChatService.stream(
      userId,
      paperId,
      dto,
      reply,
      authorization,
    );
  }

  @Post('papers/:paperId/chat/sync')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ChatExecuteResponseDto)
  @ApiOperation({ summary: 'Synchronous paper/file-scoped RAG query' })
  async executePaper(
    @CurrentUser('id') userId: string,
    @Param('paperId') paperId: string,
    @Body() dto: QueryDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.paperChatService.execute(userId, paperId, dto, authorization);
  }
}

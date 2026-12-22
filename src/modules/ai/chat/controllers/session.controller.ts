import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  ChatMessagesPageResponseDto,
  ChatSessionListResponseDto,
  ChatSessionResponseDto,
  ChatSuccessResponseDto,
  PageChatResponseDto,
} from '../dto/session-response.dto';
import {
  AppendMessagesDto,
  CreateSessionDto,
  RenameSessionDto,
} from '../dto/session.dto';
import { SessionService } from '../services/session.service';

@ApiTags('AI - Chats')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai/chats')
@UseGuards(JwtAuthGuard)
export class SessionController {
  constructor(private readonly sessionService: SessionService) {}

  @Get()
  @ApiEnvelopeResponse(ChatSessionListResponseDto)
  @ApiOperation({ summary: 'Get all chat sessions for user' })
  async getChats(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
    @Query('scope') scope?: string,
  ) {
    const chats = await this.sessionService.getChats(
      userId,
      spaceId,
      scope === 'all',
    );
    return { chats };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiEnvelopeResponse(ChatSessionResponseDto, { status: HttpStatus.CREATED })
  @ApiOperation({ summary: 'Create a new AI chat session' })
  async createChat(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateSessionDto,
  ) {
    return this.sessionService.createChat(userId, dto);
  }

  @Get('page/:pageId')
  @ApiEnvelopeResponse(PageChatResponseDto)
  @ApiOperation({ summary: 'Get active AI chat session for a page' })
  async getPageChat(
    @Param('pageId') pageId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.sessionService.getPageChat(pageId, userId);
  }

  @Delete('page/:pageId')
  @ApiEnvelopeResponse(ChatSuccessResponseDto)
  @ApiOperation({ summary: 'Clear AI chat session for a page' })
  async clearPageChat(
    @Param('pageId') pageId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.sessionService.clearPageChat(pageId, userId);
  }

  @Get(':chatId')
  @ApiEnvelopeResponse(ChatSessionResponseDto)
  @ApiOperation({ summary: 'Get details and messages of a chat session' })
  async getChat(
    @Param('chatId') chatId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.sessionService.getChat(chatId, userId);
  }

  @Get(':chatId/messages')
  @ApiEnvelopeResponse(ChatMessagesPageResponseDto)
  @ApiOperation({ summary: 'Get paginated messages of a chat session' })
  async getChatMessages(
    @Param('chatId') chatId: string,
    @CurrentUser('id') userId: string,
    @Query('limit') limit?: number,
    @Query('skip') skip?: number,
  ) {
    return this.sessionService.getChatMessages(chatId, userId, { limit, skip });
  }

  @Post(':chatId/messages')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ChatSessionResponseDto)
  @ApiOperation({ summary: 'Append messages to an existing chat session' })
  async appendMessages(
    @Param('chatId') chatId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: AppendMessagesDto,
  ) {
    if (
      !Array.isArray(dto?.messages) ||
      dto.messages.some((m) => (m?.role as string) !== 'user')
    ) {
      throw new BadRequestException(
        'Only user messages can be appended by client',
      );
    }
    return this.sessionService.appendMessages(chatId, userId, dto);
  }

  @Patch(':chatId')
  @ApiEnvelopeResponse(ChatSessionResponseDto)
  @ApiOperation({ summary: 'Rename an AI chat session' })
  async renameChat(
    @Param('chatId') chatId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: RenameSessionDto,
  ) {
    return this.sessionService.renameChat(chatId, userId, dto);
  }

  @Delete(':chatId')
  @ApiEnvelopeResponse(ChatSuccessResponseDto)
  @ApiOperation({ summary: 'Delete an AI chat session' })
  async deleteChat(
    @Param('chatId') chatId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.sessionService.deleteChat(chatId, userId);
  }
}

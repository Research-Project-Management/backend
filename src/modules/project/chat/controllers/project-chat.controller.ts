import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PartialType } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ProjectChannelService } from '../services/project-channel.service';
import { CreateProjectChannelDto } from '../dto/create-project-channel.dto';
import {
  ChatConversationRecordResponseDto,
  DeleteProjectChannelResponseDto,
  ProjectChannelSummaryResponseDto,
  UpdateProjectChannelResponseDto,
} from '../dto/chat-response.dto';

export class UpdateProjectChannelDto extends PartialType(
  CreateProjectChannelDto,
) {}

@ApiTags('Chat')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ProjectChatController {
  constructor(private readonly projectChannelService: ProjectChannelService) {}

  @Post('chat/enable')
  @RequirePermission(Permission.CHAT_MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Enable project chat for the space (creates default #general channel and auto-enrolls members)',
  })
  @ApiEnvelopeResponse(ChatConversationRecordResponseDto)
  async enableProjectChat(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectChannelService.enableProjectChat(spaceId, userId);
  }

  @Get('channels')
  @RequirePermission(Permission.CHAT_READ)
  @ApiOperation({
    summary: 'List all chat channels belonging to the specified space',
  })
  @ApiEnvelopeResponse(ProjectChannelSummaryResponseDto, { isArray: true })
  async listChannels(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectChannelService.listProjectChannels(spaceId, userId);
  }

  @Post('channels')
  @RequirePermission(Permission.CHAT_MANAGE)
  @ApiOperation({
    summary:
      'Create a new custom channel in the space (Owner / Coordinator only)',
  })
  @ApiEnvelopeResponse(ChatConversationRecordResponseDto, {
    status: HttpStatus.CREATED,
  })
  async createChannel(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectChannelDto,
  ) {
    return this.projectChannelService.createChannel(spaceId, userId, dto);
  }

  @Patch('channels/:channelId')
  @RequirePermission(Permission.CHAT_MANAGE)
  @ApiOperation({
    summary: 'Update channel name or topic (Owner / Coordinator only)',
  })
  @ApiEnvelopeResponse(UpdateProjectChannelResponseDto)
  async updateChannel(
    @Param('spaceId') spaceId: string,
    @Param('channelId') channelId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateProjectChannelDto,
  ) {
    return this.projectChannelService.updateChannel(
      spaceId,
      channelId,
      userId,
      dto,
    );
  }

  @Delete('channels/:channelId')
  @RequirePermission(Permission.CHAT_MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Delete a custom channel from the space (cannot delete default channel)',
  })
  @ApiEnvelopeResponse(DeleteProjectChannelResponseDto)
  async deleteChannel(
    @Param('spaceId') spaceId: string,
    @Param('channelId') channelId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.projectChannelService.deleteChannel(spaceId, channelId, userId);
  }
}

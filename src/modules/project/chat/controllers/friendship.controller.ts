import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Param,
  Query,
  UseGuards,
  BadRequestException,
  ParseUUIDPipe,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { AuthGuard, CurrentUser } from '@/modules/identity/auth';
import { FriendshipService } from '../services/friendship.service';
import {
  ChatSearchUserResponseDto,
  FriendEntryResponseDto,
  FriendshipRecordResponseDto,
  PendingFriendRequestsResponseDto,
} from '../dto/friendship-response.dto';

@ApiTags('Chat')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/chat/friends')
@UseGuards(AuthGuard)
export class FriendshipController {
  constructor(private readonly friendshipService: FriendshipService) {}

  @Get()
  @ApiOperation({ summary: 'List accepted friends' })
  @ApiEnvelopeResponse(FriendEntryResponseDto, { isArray: true })
  async getFriends(@CurrentUser('id') userId: string) {
    return this.friendshipService.getFriends(userId);
  }

  @Get('requests')
  @ApiOperation({ summary: 'List incoming and outgoing friend requests' })
  @ApiEnvelopeResponse(PendingFriendRequestsResponseDto)
  async getPendingRequests(@CurrentUser('id') userId: string) {
    return this.friendshipService.getPendingRequests(userId);
  }

  @Get('search')
  @ApiOperation({ summary: 'Search users with friendship context' })
  @ApiEnvelopeResponse(ChatSearchUserResponseDto, { isArray: true })
  async searchUsers(
    @CurrentUser('id') userId: string,
    @Query('q') query?: string,
  ) {
    return this.friendshipService.searchUsers(userId, query);
  }

  @Post('request')
  @ApiOperation({ summary: 'Send friend request (targetUserId in body)' })
  @ApiEnvelopeResponse(FriendshipRecordResponseDto, {
    status: HttpStatus.CREATED,
  })
  async sendRequestBody(
    @CurrentUser('id') userId: string,
    @Body('targetUserId') targetUserId: string,
  ) {
    if (!targetUserId) {
      throw new BadRequestException('targetUserId is required');
    }
    return this.friendshipService.sendRequest(userId, targetUserId);
  }

  @Post('request/:targetUserId')
  @ApiOperation({ summary: 'Send friend request to target user' })
  @ApiEnvelopeResponse(FriendshipRecordResponseDto, {
    status: HttpStatus.CREATED,
  })
  async sendRequest(
    @CurrentUser('id') userId: string,
    @Param('targetUserId', ParseUUIDPipe) targetUserId: string,
  ) {
    return this.friendshipService.sendRequest(userId, targetUserId);
  }

  @Post('requests/:requestId/respond')
  @ApiOperation({ summary: 'Accept or decline a friend request' })
  @ApiEnvelopeResponse(FriendshipRecordResponseDto, {
    status: HttpStatus.CREATED,
  })
  async respondRequest(
    @CurrentUser('id') userId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body('action') action: 'accept' | 'decline',
  ) {
    if (action === 'accept') {
      return this.friendshipService.acceptRequest(userId, requestId);
    } else if (action === 'decline') {
      return this.friendshipService.declineRequest(userId, requestId);
    }
    throw new BadRequestException('Invalid action. Must be accept or decline');
  }

  @Put('requests/:requestId/accept')
  @ApiOperation({ summary: 'Accept a friend request' })
  @ApiEnvelopeResponse(FriendshipRecordResponseDto)
  async acceptRequest(
    @CurrentUser('id') userId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.friendshipService.acceptRequest(userId, requestId);
  }

  @Put('requests/:requestId/decline')
  @ApiOperation({ summary: 'Decline a friend request' })
  @ApiEnvelopeResponse(FriendshipRecordResponseDto)
  async declineRequest(
    @CurrentUser('id') userId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.friendshipService.declineRequest(userId, requestId);
  }
}

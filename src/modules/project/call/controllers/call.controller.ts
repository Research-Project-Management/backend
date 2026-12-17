import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { AuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  ActiveCallsResponseDto,
  CallHistoryItemResponseDto,
  IceServersResponseDto,
} from '../dto/call-response.dto';
import { GetCallHistoryQueryDto } from '../dto/call.dto';
import { CallService } from '../services/call.service';
import { TurnService } from '../services/turn.service';

@ApiTags('Calls')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/calls')
@UseGuards(AuthGuard)
export class CallController {
  constructor(
    private readonly turnService: TurnService,
    private readonly callService: CallService,
  ) {}

  @Get('ice-servers')
  @ApiOperation({
    summary:
      'Get STUN/TURN ICE server configuration with ephemeral credentials',
  })
  @ApiEnvelopeResponse(IceServersResponseDto)
  public getIceServers(@CurrentUser('id') userId: string) {
    return this.turnService.getIceServersForUser(userId);
  }

  @Get('active')
  @ApiOperation({
    summary: 'Get active call and open group/channel huddles for current user',
  })
  @ApiEnvelopeResponse(ActiveCallsResponseDto)
  public async getActiveCalls(@CurrentUser('id') userId: string) {
    return this.callService.getActiveCallsForUser(userId);
  }

  @Get('conversations/:id/history')
  @ApiOperation({
    summary: 'Get recent voice/video call history for a conversation',
  })
  @ApiEnvelopeResponse(CallHistoryItemResponseDto, { isArray: true })
  public async getHistory(
    @Param('id') conversationId: string,
    @CurrentUser('id') userId: string,
    @Query() query: GetCallHistoryQueryDto,
  ) {
    return this.callService.getCallHistory(
      conversationId,
      userId,
      query.limit ?? 20,
    );
  }
}

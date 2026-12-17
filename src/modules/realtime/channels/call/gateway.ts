import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
  UseFilters,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  WsAuthService,
  createWsConnectionMiddleware,
  type WsUserSession,
} from '../../core/auth';
import { RealtimeEventBus } from '../../core/bus';
import { REALTIME_NAMESPACES, createWsCorsOptions } from '../../core/config';
import {
  RealtimeAccessDeniedException,
  RealtimeAuthRequiredException,
  RealtimeException,
  RealtimeValidationFailedException,
  WsAllExceptionsFilter,
} from '../../core/errors';
import { WsRateLimiter } from '../../core/rate-limit';
import { emitToLocalRoom } from '../../core/rooms';
import {
  CALL_REALTIME_PORT,
  type CallRealtimePort,
  type RealtimeCallState,
} from '../../ports/call';
import { CALL_EVENTS, CALL_ROOMS, CallRealtimeConfigService } from './config';
import {
  CallIdWsDto,
  CallMediaStateWsDto,
  CallSignalWsDto,
  InitiateCallWsDto,
  RejectCallWsDto,
} from './dto';
import { CallLifecycleScheduler } from './scheduler';

@Injectable()
@UseFilters(WsAllExceptionsFilter)
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@WebSocketGateway({
  cors: createWsCorsOptions(),
  namespace: REALTIME_NAMESPACES.CALL,
})
export class CallGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(CallGateway.name);
  private readonly scheduler = new CallLifecycleScheduler();
  private readonly socketCalls = new Map<string, Set<string>>();

  constructor(
    private readonly authService: WsAuthService,
    @Inject(CALL_REALTIME_PORT) private readonly callPort: CallRealtimePort,
    private readonly rateLimiter: WsRateLimiter,
    private readonly callConfig: CallRealtimeConfigService,
    @Optional() private readonly realtimeBus?: RealtimeEventBus,
  ) {}

  public onModuleDestroy(): void {
    this.scheduler.clearAll();
    this.socketCalls.clear();
  }

  public afterInit(server: Server): void {
    server.use(createWsConnectionMiddleware(this.authService));
    this.logger.log('Call WebSocket Gateway initialized on /call');
  }

  public async handleConnection(client: Socket): Promise<void> {
    try {
      const existing = client.data as Partial<WsUserSession> | undefined;
      if (!existing?.authenticated) {
        const session = await this.authService.authenticateSocket(client);
        client.data = { ...existing, ...session };
      }
      const { userId } = this.getAuthenticatedUser(client);
      await client.join(CALL_ROOMS.user(userId));
    } catch (err: unknown) {
      this.logger.warn(
        `Unauthorized call socket ${client.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      client.disconnect(true);
    }
  }

  public handleDisconnect(client: Socket): void {
    this.rateLimiter.cleanupSocket(client.id);
    const userId = (client.data as Partial<WsUserSession> | undefined)?.userId;
    const activeCallIds = this.socketCalls.get(client.id);
    this.socketCalls.delete(client.id);

    if (!userId) return;
    void client.leave(CALL_ROOMS.user(userId));

    if (!activeCallIds || activeCallIds.size === 0) return;
    for (const callId of activeCallIds) {
      this.scheduler.scheduleDisconnectGrace(callId, userId, (cId, uId) =>
        this.finalizeDisconnectedUser(cId, uId),
      );
    }
  }

  @SubscribeMessage(CALL_EVENTS.INITIATE)
  public async handleInitiate(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: InitiateCallWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.INITIATE);
    const { userId } = this.getAuthenticatedUser(client);

    const res = await this.runWithMappedErrors(() =>
      this.callPort.initiateCall(
        payload.conversationId,
        userId,
        payload.callType,
      ),
    );

    if (res.outcome === 'busy') {
      await this.publishCallLog(
        res.state.conversationId,
        res.callLogMessage,
        res.memberIds,
      );
      return { success: false, busy: true, state: res.state };
    }

    await this.trackSocketInCall(client, res.state.callId, userId);

    if (res.outcome === 'joined_huddle') {
      emitToLocalRoom(
        this.server,
        CALL_ROOMS.call(res.state.callId),
        CALL_EVENTS.PARTICIPANT_JOINED,
        { callId: res.state.callId, userId, state: res.state },
      );
      this.broadcastHuddleUpdate(res.memberIds, res.state, true);
      return { success: true, state: res.state };
    }

    this.scheduler.scheduleRingTimeout(res.state.callId, (cId) =>
      this.handleRingExpired(cId),
    );
    const recipientRooms = res.memberIds
      .filter((id) => id !== userId)
      .map((id) => CALL_ROOMS.user(id));
    if (recipientRooms.length > 0) {
      emitToLocalRoom(this.server, recipientRooms, CALL_EVENTS.INCOMING, {
        state: res.state,
      });
    }

    return { success: true, state: res.state };
  }

  @SubscribeMessage(CALL_EVENTS.ACCEPT)
  public async handleAccept(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallIdWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.ACCEPT);
    const { userId } = this.getAuthenticatedUser(client);

    const res = await this.runWithMappedErrors(() =>
      this.callPort.acceptCall(payload.callId, userId),
    );

    this.scheduler.clearRingTimeout(payload.callId);
    await this.trackSocketInCall(client, payload.callId, userId);

    emitToLocalRoom(
      this.server,
      [CALL_ROOMS.call(payload.callId), CALL_ROOMS.user(res.state.initiatorId)],
      CALL_EVENTS.ACCEPTED,
      { callId: payload.callId, acceptedBy: userId, state: res.state },
    );

    emitToLocalRoom(this.server, CALL_ROOMS.user(userId), CALL_EVENTS.CLAIMED, {
      callId: payload.callId,
      claimedSocketId: client.id,
      action: 'accepted',
    });

    return { success: true, state: res.state };
  }

  @SubscribeMessage(CALL_EVENTS.REJECT)
  public async handleReject(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RejectCallWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.REJECT);
    const { userId } = this.getAuthenticatedUser(client);

    const res = await this.runWithMappedErrors(() =>
      this.callPort.rejectCall(payload.callId, userId, payload.reason),
    );

    this.scheduler.clearRingTimeout(payload.callId);
    this.emitCallEnded(res.memberIds, res.state, payload.reason ?? 'declined');
    await this.publishCallLog(
      res.state.conversationId,
      res.callLogMessage,
      res.memberIds,
    );

    return { success: true, state: res.state };
  }

  @SubscribeMessage(CALL_EVENTS.JOIN)
  public async handleJoinHuddle(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallIdWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.JOIN);
    const { userId } = this.getAuthenticatedUser(client);

    const res = await this.runWithMappedErrors(() =>
      this.callPort.joinHuddle(payload.callId, userId),
    );

    await this.trackSocketInCall(client, payload.callId, userId);
    client
      .to(CALL_ROOMS.call(payload.callId))
      .emit(CALL_EVENTS.PARTICIPANT_JOINED, {
        callId: payload.callId,
        userId,
        state: res.state,
      });
    this.broadcastHuddleUpdate(res.memberIds, res.state, true);

    return { success: true, state: res.state };
  }

  @SubscribeMessage(CALL_EVENTS.LEAVE)
  public async handleLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallIdWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.LEAVE);
    return this.performLeaveOrEnd(client, payload.callId, 'hangup', false);
  }

  @SubscribeMessage(CALL_EVENTS.END)
  public async handleEnd(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallIdWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.END);
    return this.performLeaveOrEnd(client, payload.callId, 'hangup', true);
  }

  @SubscribeMessage(CALL_EVENTS.SIGNAL)
  public async handleSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallSignalWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.SIGNAL);
    const { userId } = this.getAuthenticatedUser(client);

    const session = await this.callPort.getSession(payload.callId);
    if (!session) {
      throw new RealtimeAccessDeniedException('Call session not active');
    }

    const senderInCall = session.participants.some((p) => p.userId === userId);
    const targetInCall = session.participants.some(
      (p) => p.userId === payload.targetUserId,
    );
    if (!senderInCall || !targetInCall) {
      throw new RealtimeAccessDeniedException(
        'Both users must belong to the active call',
      );
    }

    emitToLocalRoom(
      this.server,
      CALL_ROOMS.user(payload.targetUserId),
      CALL_EVENTS.SIGNAL,
      {
        callId: payload.callId,
        fromUserId: userId,
        signalType: payload.signalType,
        payload: payload.payload,
      },
    );

    return { success: true };
  }

  @SubscribeMessage(CALL_EVENTS.MEDIA_STATE)
  public async handleMediaState(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: CallMediaStateWsDto,
  ) {
    this.enforceRateLimit(client, CALL_EVENTS.MEDIA_STATE);
    const { userId } = this.getAuthenticatedUser(client);

    const updated = await this.callPort.updateParticipantMedia(
      payload.callId,
      userId,
      {
        micEnabled: payload.micEnabled,
        camEnabled: payload.camEnabled,
        screenSharing: payload.screenSharing,
      },
    );
    if (!updated) {
      return { success: false };
    }

    client.to(CALL_ROOMS.call(payload.callId)).emit(CALL_EVENTS.MEDIA_STATE, {
      callId: payload.callId,
      userId,
      micEnabled: payload.micEnabled,
      camEnabled: payload.camEnabled,
      screenSharing: payload.screenSharing,
    });

    return { success: true };
  }

  private async performLeaveOrEnd(
    client: Socket,
    callId: string,
    reason: string,
    forceEnd: boolean,
  ) {
    const { userId } = this.getAuthenticatedUser(client);
    this.untrackSocketInCall(client, callId, userId);

    const res = await this.runWithMappedErrors(() =>
      this.callPort.leaveOrEndCall(callId, userId, reason, forceEnd),
    );

    await this.broadcastLeaveOrEndOutcome(res, reason, userId);
    return { success: true, ended: res.ended, state: res.state };
  }

  private async handleRingExpired(callId: string): Promise<void> {
    try {
      const res = await this.callPort.expireRingingCall(callId);
      if (!res) return;
      this.emitCallEnded(res.memberIds, res.state, 'timeout');
      await this.publishCallLog(
        res.state.conversationId,
        res.callLogMessage,
        res.memberIds,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to expire ringing call ${callId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async finalizeDisconnectedUser(
    callId: string,
    userId: string,
  ): Promise<void> {
    try {
      if (this.server && typeof this.server.in === 'function') {
        const sockets = await this.server
          .in(CALL_ROOMS.call(callId))
          .fetchSockets();
        const stillConnected = sockets.some(
          (s) =>
            (s.data as Partial<WsUserSession> | undefined)?.userId === userId,
        );
        if (stillConnected) return;
      }

      const res = await this.callPort.leaveOrEndCall(
        callId,
        userId,
        'disconnect',
        false,
      );
      await this.broadcastLeaveOrEndOutcome(res, 'disconnect', userId);
    } catch (err: unknown) {
      this.logger.debug(
        `Disconnect cleanup skipped for call ${callId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async broadcastLeaveOrEndOutcome(
    res: Awaited<ReturnType<CallRealtimePort['leaveOrEndCall']>>,
    reason: string,
    userId: string,
  ): Promise<void> {
    if (res.ended) {
      this.scheduler.clearRingTimeout(res.state.callId);
      this.emitCallEnded(res.memberIds, res.state, reason);
      if (res.state.mode === 'huddle') {
        this.broadcastHuddleUpdate(res.memberIds, res.state, false);
      }
      await this.publishCallLog(
        res.state.conversationId,
        res.callLogMessage,
        res.memberIds,
      );
      return;
    }

    emitToLocalRoom(
      this.server,
      CALL_ROOMS.call(res.state.callId),
      CALL_EVENTS.PARTICIPANT_LEFT,
      { userId, callId: res.state.callId, state: res.state },
    );
    this.broadcastHuddleUpdate(res.memberIds, res.state, true);
  }

  private async trackSocketInCall(
    client: Socket,
    callId: string,
    userId: string,
  ): Promise<void> {
    this.scheduler.clearDisconnectGrace(callId, userId);
    await client.join(CALL_ROOMS.call(callId));
    let set = this.socketCalls.get(client.id);
    if (!set) {
      set = new Set<string>();
      this.socketCalls.set(client.id, set);
    }
    set.add(callId);
  }

  private untrackSocketInCall(
    client: Socket,
    callId: string,
    userId: string,
  ): void {
    this.scheduler.clearDisconnectGrace(callId, userId);
    void client.leave(CALL_ROOMS.call(callId));
    this.socketCalls.get(client.id)?.delete(callId);
  }

  private emitCallEnded(
    memberIds: string[],
    state: RealtimeCallState,
    reason: string,
  ): void {
    const rooms = [
      CALL_ROOMS.call(state.callId),
      ...memberIds.map((id) => CALL_ROOMS.user(id)),
    ];
    emitToLocalRoom(this.server, rooms, CALL_EVENTS.ENDED, {
      callId: state.callId,
      conversationId: state.conversationId,
      status: state.status,
      reason,
      state,
    });
  }

  private broadcastHuddleUpdate(
    memberIds: string[],
    state: RealtimeCallState,
    active: boolean,
  ): void {
    const userRooms = memberIds.map((id) => CALL_ROOMS.user(id));
    if (userRooms.length === 0) return;

    emitToLocalRoom(this.server, userRooms, CALL_EVENTS.HUDDLE_UPDATED, {
      conversationId: state.conversationId,
      active,
      state: active ? state : null,
    });
  }

  private async publishCallLog(
    conversationId: string,
    callLogMessage: unknown,
    memberIds: string[],
  ): Promise<void> {
    if (!callLogMessage || !this.realtimeBus) return;
    await this.realtimeBus.publish({
      type: 'chat:message',
      conversationId,
      message: callLogMessage,
      memberIds,
    });
  }

  private getAuthenticatedUser(client: Socket): {
    userId: string;
    name?: string;
  } {
    const data = client.data as Partial<WsUserSession> | undefined;
    if (
      !data?.authenticated ||
      typeof data.userId !== 'string' ||
      data.userId.length === 0
    ) {
      throw new RealtimeAuthRequiredException();
    }
    return {
      userId: data.userId,
      name:
        typeof data.name === 'string' && data.name.trim()
          ? data.name.trim()
          : undefined,
    };
  }

  private enforceRateLimit(client: Socket, eventName: string): void {
    this.rateLimiter.consumeOrThrow(
      client,
      eventName,
      this.callConfig.getRateLimitPolicy(),
    );
  }

  private async runWithMappedErrors<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err: unknown) {
      if (
        err instanceof ForbiddenException ||
        err instanceof NotFoundException
      ) {
        throw new RealtimeAccessDeniedException(err.message);
      }
      if (
        err instanceof ConflictException ||
        err instanceof BadRequestException
      ) {
        throw new RealtimeValidationFailedException(err.message);
      }
      if (err instanceof RealtimeException) {
        throw err;
      }
      throw err;
    }
  }
}

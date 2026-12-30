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
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UseFilters,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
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
  RealtimeValidationFailedException,
  WsAllExceptionsFilter,
} from '../../core/errors';
import { WsRateLimiter } from '../../core/rate-limit';
import {
  WS_ROOM_PREFIXES,
  emitToLocalRoom,
  evictUserFromRoom,
} from '../../core/rooms';
import {
  EXPERIMENTS_ACCESS_PORT,
  type ExperimentsAccessPort,
} from '../../ports/experiments';
import {
  EXPERIMENTS_EVENTS,
  EXPERIMENTS_ROOMS,
  ExperimentsRealtimeConfigService,
} from './config';
import { ExperimentRunRoomWsDto, ExperimentSpaceRoomWsDto } from './dto';
import { ExperimentsWsGuard, type ExperimentsSocketData } from './guard';

@Injectable()
@UseFilters(WsAllExceptionsFilter)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
  }),
)
@WebSocketGateway({
  cors: createWsCorsOptions(),
  namespace: REALTIME_NAMESPACES.EXPERIMENTS,
})
export class ExperimentsGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(ExperimentsGateway.name);
  private unsubscribeBus?: () => void;

  constructor(
    private readonly authService: WsAuthService,
    private readonly rateLimiter: WsRateLimiter,
    private readonly experimentsConfig: ExperimentsRealtimeConfigService,
    @Inject(EXPERIMENTS_ACCESS_PORT)
    private readonly accessPort: ExperimentsAccessPort,
    @Optional() private readonly realtimeBus?: RealtimeEventBus,
  ) {}

  public onModuleInit(): void {
    if (!this.realtimeBus) {
      return;
    }

    this.unsubscribeBus = this.realtimeBus.subscribe(async (envelope) => {
      if (envelope.type === 'experiments:space-event') {
        emitToLocalRoom(
          this.server,
          EXPERIMENTS_ROOMS.space(envelope.spaceId),
          envelope.event,
          envelope.payload,
        );
      } else if (envelope.type === 'experiments:run-stream') {
        emitToLocalRoom(
          this.server,
          EXPERIMENTS_ROOMS.run(envelope.spaceId, envelope.runId),
          envelope.event,
          envelope.payload,
        );
      } else if (envelope.type === 'member:removed') {
        await this.handleMemberRemoved(
          envelope.projectId ?? envelope.spaceId,
          envelope.userId,
        );
      } else if (envelope.type === 'project:deleted') {
        await this.handleProjectDeleted(envelope.projectId ?? envelope.spaceId);
      }
    });
  }

  public onModuleDestroy(): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = undefined;
  }

  public afterInit(server: Server): void {
    server.use(createWsConnectionMiddleware(this.authService));
    this.logger.log(
      'Experiments WebSocket Gateway initialized on /experiments',
    );
  }

  public async handleConnection(client: Socket): Promise<void> {
    try {
      const existingData = client.data as Partial<WsUserSession> | undefined;
      if (!existingData?.authenticated) {
        const session = await this.authService.authenticateSocket(client);
        client.data = {
          ...existingData,
          ...session,
        };
      }

      const userId = this.getAuthenticatedUserId(client);
      this.logger.debug(
        `Experiments socket ${client.id} connected for user ${userId}`,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Unauthorized experiments socket connection on ${client.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      client.disconnect(true);
    }
  }

  public handleDisconnect(client: Socket): void {
    this.rateLimiter.cleanupSocket(client.id);
  }

  @UseGuards(ExperimentsWsGuard)
  @SubscribeMessage(EXPERIMENTS_EVENTS.JOIN_SPACE)
  public async handleJoinSpace(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: ExperimentSpaceRoomWsDto,
  ) {
    this.enforceRateLimit(client, EXPERIMENTS_EVENTS.JOIN_SPACE);
    const userId = this.getAuthenticatedUserId(client);
    const resolved = await this.resolveCanonicalSpace(
      client,
      userId,
      payload.spaceId,
    );
    const room = EXPERIMENTS_ROOMS.space(resolved.spaceId);
    await client.join(room);
    this.trackProjectSpaceOnSocket(
      client,
      resolved.projectId,
      resolved.spaceId,
    );

    this.logger.debug(`User ${userId} joined experiments space room ${room}`);
    return {
      success: true,
      spaceId: resolved.spaceId,
      spaceType: resolved.spaceType,
      projectId: resolved.projectId,
    };
  }

  @SubscribeMessage(EXPERIMENTS_EVENTS.LEAVE_SPACE)
  public async handleLeaveSpace(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: ExperimentSpaceRoomWsDto,
  ) {
    this.enforceRateLimit(client, EXPERIMENTS_EVENTS.LEAVE_SPACE);
    this.getAuthenticatedUserId(client);
    const rawSpaceId = payload.spaceId.trim();

    const knownSpace = (client.data as ExperimentsSocketData | undefined)
      ?.resolvedExperimentSpace;
    const spaceId =
      knownSpace?.spaceId === rawSpaceId ? knownSpace.spaceId : rawSpaceId;
    await client.leave(EXPERIMENTS_ROOMS.space(spaceId));
    return {
      success: true,
      spaceId,
      ...(knownSpace?.spaceId === spaceId
        ? { spaceType: knownSpace.spaceType }
        : {}),
    };
  }

  @UseGuards(ExperimentsWsGuard)
  @SubscribeMessage(EXPERIMENTS_EVENTS.JOIN_RUN)
  public async handleJoinRun(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: ExperimentRunRoomWsDto,
  ) {
    this.enforceRateLimit(client, EXPERIMENTS_EVENTS.JOIN_RUN);
    const userId = this.getAuthenticatedUserId(client);
    const runId = payload.runId?.trim();
    if (!runId) {
      throw new RealtimeValidationFailedException('Invalid runId');
    }

    const resolved = await this.resolveCanonicalSpace(
      client,
      userId,
      payload.spaceId,
    );
    if (!(await this.accessPort.hasActiveRunInSpace(resolved.spaceId, runId))) {
      throw new RealtimeAccessDeniedException(
        'Experiment run is not active in this space',
      );
    }
    const room = EXPERIMENTS_ROOMS.run(resolved.spaceId, runId);
    await client.join(room);
    this.trackProjectSpaceOnSocket(
      client,
      resolved.projectId,
      resolved.spaceId,
    );

    this.logger.debug(`User ${userId} joined experiment run stream ${room}`);
    return {
      success: true,
      spaceId: resolved.spaceId,
      spaceType: resolved.spaceType,
      runId,
    };
  }

  @SubscribeMessage(EXPERIMENTS_EVENTS.LEAVE_RUN)
  public async handleLeaveRun(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: ExperimentRunRoomWsDto,
  ) {
    this.enforceRateLimit(client, EXPERIMENTS_EVENTS.LEAVE_RUN);
    this.getAuthenticatedUserId(client);
    const rawSpaceId = payload.spaceId.trim();
    const runId = payload.runId.trim();

    const knownSpace = (client.data as ExperimentsSocketData | undefined)
      ?.resolvedExperimentSpace;
    const spaceId =
      knownSpace?.spaceId === rawSpaceId ? knownSpace.spaceId : rawSpaceId;
    await client.leave(EXPERIMENTS_ROOMS.run(spaceId, runId));

    return {
      success: true,
      spaceId,
      ...(knownSpace?.spaceId === spaceId
        ? { spaceType: knownSpace.spaceType }
        : {}),
      runId,
    };
  }

  public async handleMemberRemoved(
    projectId: string,
    userId: string,
  ): Promise<void> {
    if (!projectId || !userId) {
      return;
    }

    await this.accessPort
      .invalidateProjectAccessCache(projectId, userId)
      .catch(() => {});

    const resolvedSpaceId = await this.accessPort
      .resolveProjectSpaceId(projectId)
      .catch(() => null);
    const candidateSpaceIds = new Set<string>(
      resolvedSpaceId ? [resolvedSpaceId] : [],
    );

    for (const spaceId of candidateSpaceIds) {
      await evictUserFromRoom(
        this.server,
        EXPERIMENTS_ROOMS.space(spaceId),
        userId,
        EXPERIMENTS_EVENTS.ACCESS_REVOKED,
        { spaceId, projectId },
        { localOnly: true },
      );
      await this.evictRunRoomsForSpace(spaceId, projectId, userId);
    }
  }

  public async handleProjectDeleted(projectId: string): Promise<void> {
    if (!projectId) {
      return;
    }

    const resolvedSpaceId = await this.accessPort
      .resolveProjectSpaceId(projectId)
      .catch(() => null);
    const candidateSpaceIds = new Set<string>(
      resolvedSpaceId ? [resolvedSpaceId] : [],
    );

    for (const spaceId of candidateSpaceIds) {
      emitToLocalRoom(
        this.server,
        EXPERIMENTS_ROOMS.space(spaceId),
        EXPERIMENTS_EVENTS.ACCESS_REVOKED,
        { spaceId, projectId },
      );
      await this.evictRunRoomsForSpace(spaceId, projectId);
    }
  }

  private async evictRunRoomsForSpace(
    spaceId: string,
    projectId: string,
    targetUserId?: string,
  ): Promise<void> {
    if (!this.server) {
      return;
    }
    const localTarget = this.server.local ?? this.server;
    if (typeof localTarget.fetchSockets !== 'function') {
      return;
    }

    const runRoomPrefix = `${WS_ROOM_PREFIXES.EXP_RUN}:${spaceId}:`;
    const spaceRoom = EXPERIMENTS_ROOMS.space(spaceId);
    const sockets = await localTarget.fetchSockets();

    for (const remoteSocket of sockets) {
      const socketData = remoteSocket.data as ExperimentsSocketData | undefined;
      if (targetUserId && socketData?.userId !== targetUserId) {
        continue;
      }

      const matchingRooms = Array.from(remoteSocket.rooms ?? []).filter(
        (r) =>
          r.startsWith(runRoomPrefix) || (!targetUserId && r === spaceRoom),
      );
      if (matchingRooms.length === 0) {
        continue;
      }

      remoteSocket.emit(EXPERIMENTS_EVENTS.ACCESS_REVOKED, {
        spaceId,
        projectId,
      });
      for (const room of matchingRooms) {
        remoteSocket.leave(room);
      }
    }
  }

  private async resolveCanonicalSpace(
    _client: Socket,
    userId: string,
    rawSpaceId: string,
  ): Promise<{
    spaceId: string;
    spaceType: 'personal' | 'project';
    projectId: string | null;
  }> {
    const resolved = await this.accessPort.resolveReadAccess(
      userId,
      rawSpaceId.trim(),
    );
    if (!resolved) {
      throw new RealtimeAccessDeniedException(
        'Access denied to experiment space',
      );
    }
    return resolved;
  }

  private trackProjectSpaceOnSocket(
    client: Socket,
    projectId: string | null,
    spaceId: string,
  ): void {
    if (!projectId) {
      return;
    }
    const data = (client.data ?? {}) as ExperimentsSocketData;
    const map = { ...(data.joinedProjectSpaces ?? {}) };
    const existing = new Set(map[projectId] ?? []);
    existing.add(spaceId);
    map[projectId] = Array.from(existing);
    data.joinedProjectSpaces = map;
    client.data = data;
  }

  private getAuthenticatedUserId(client: Socket): string {
    const data = client.data as Partial<WsUserSession> | undefined;
    if (
      !data?.authenticated ||
      typeof data.userId !== 'string' ||
      data.userId.length === 0
    ) {
      throw new RealtimeAuthRequiredException();
    }
    return data.userId;
  }

  private enforceRateLimit(client: Socket, eventName: string): void {
    this.rateLimiter.consumeOrThrow(
      client,
      eventName,
      this.experimentsConfig.getRateLimitPolicy(),
    );
  }
}

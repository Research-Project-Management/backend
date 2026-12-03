import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { Server, Socket } from 'socket.io';
import type { ActiveCallState } from '@/modules/project/call/domain/call.types';
import {
  CALL_EVENTS,
  CALL_ROOMS,
  CallRealtimeConfigService,
} from '@/modules/realtime/channels/call/config';
import { CallGateway } from '@/modules/realtime/channels/call/gateway';
import type { CallRealtimePort } from '@/modules/realtime/ports/call';
import { RealtimeEventBus } from '@/modules/realtime/core/bus';
import {
  RealtimeAccessDeniedException,
  WsRateLimiter,
  type WsAuthService,
} from '@/modules/realtime';

describe('CallGateway Unit Tests', () => {
  let gateway: CallGateway;
  let mockAuthService: jest.Mocked<WsAuthService>;
  let mockCallPort: jest.Mocked<CallRealtimePort>;
  let rateLimiter: WsRateLimiter;
  let callConfig: CallRealtimeConfigService;
  let realtimeBus: RealtimeEventBus;
  let roomEmitMap: Map<string, jest.Mock>;
  let mockServer: Server;

  const baseState: ActiveCallState = {
    callId: '11111111-1111-4111-8111-111111111111',
    conversationId: '22222222-2222-4222-8222-222222222222',
    conversationName: 'Alice',
    conversationType: 'direct',
    initiatorId: 'user-1',
    callType: 'video',
    mode: 'direct',
    status: 'ringing',
    startedAt: '2026-12-03T08:00:00.000Z',
    answeredAt: null,
    participants: [
      {
        userId: 'user-1',
        name: 'Alice',
        avatar: null,
        micEnabled: true,
        camEnabled: true,
        screenSharing: false,
        joinedAt: '2026-12-03T08:00:00.000Z',
      },
    ],
  };

  const makeSocket = (userId = 'user-1', id = 'sock-1') => {
    const rooms = new Set<string>();
    const join = jest.fn(async (room: string) => {
      rooms.add(room);
    });
    const leave = jest.fn(async (room: string) => {
      rooms.delete(room);
    });
    const clientEmitMap = new Map<string, jest.Mock>();
    const clientTo = jest.fn((target: string) => {
      let fn = clientEmitMap.get(target);
      if (!fn) {
        fn = jest.fn();
        clientEmitMap.set(target, fn);
      }
      return { emit: fn };
    });

    const socket = fromPartial<Socket>({
      id,
      data: { authenticated: true, userId, name: 'Test User' },
      rooms,
      join,
      leave,
      to: clientTo,
      disconnect: jest.fn(),
    });
    return { socket, join, leave, rooms, clientEmitMap };
  };

  beforeEach(() => {
    jest.useFakeTimers();
    mockAuthService = fromPartial<jest.Mocked<WsAuthService>>({
      authenticateSocket: jest.fn(),
    });
    mockCallPort = {
      initiateCall: jest.fn(),
      acceptCall: jest.fn(),
      rejectCall: jest.fn(),
      joinHuddle: jest.fn(),
      leaveOrEndCall: jest.fn(),
      expireRingingCall: jest.fn(),
      updateParticipantMedia: jest.fn(),
      getSession: jest.fn(),
      getConversationMemberIds: jest.fn(),
    };
    rateLimiter = new WsRateLimiter();
    callConfig = new CallRealtimeConfigService();
    realtimeBus = new RealtimeEventBus();

    roomEmitMap = new Map();
    const emitForTargets = (target: string | string[]) => {
      const targets = Array.isArray(target) ? target : [target];
      return {
        emit: (event: string, payload: unknown) => {
          for (const room of targets) {
            let fn = roomEmitMap.get(room);
            if (!fn) {
              fn = jest.fn();
              roomEmitMap.set(room, fn);
            }
            fn(event, payload);
          }
        },
      };
    };

    mockServer = fromPartial<Server>({
      to: jest.fn(emitForTargets),
      local: { to: jest.fn(emitForTargets) },
      in: jest.fn(() => ({ fetchSockets: jest.fn(async () => []) })),
    });

    gateway = new CallGateway(
      mockAuthService,
      mockCallPort,
      rateLimiter,
      callConfig,
      realtimeBus,
    );
    gateway.server = mockServer;
  });

  afterEach(() => {
    gateway.onModuleDestroy();
    jest.useRealTimers();
  });

  it('initiates a direct call and notifies recipient user room', async () => {
    const { socket, join } = makeSocket('user-1', 'sock-1');
    mockCallPort.initiateCall.mockResolvedValue({
      outcome: 'ringing',
      state: baseState,
      memberIds: ['user-1', 'user-2'],
    });

    const result = await gateway.handleInitiate(socket, {
      conversationId: baseState.conversationId,
      callType: 'video',
    });

    expect(result.success).toBe(true);
    expect(join).toHaveBeenCalledWith(CALL_ROOMS.call(baseState.callId));
    expect(roomEmitMap.get(CALL_ROOMS.user('user-2'))).toHaveBeenCalledWith(
      CALL_EVENTS.INCOMING,
      { state: baseState },
    );
    expect(roomEmitMap.get(CALL_ROOMS.user('user-1'))).toBeUndefined();
  });

  it('accepts a direct call, notifies caller, and emits call:claimed to callee other tabs', async () => {
    const { socket, join } = makeSocket('user-2', 'sock-2');
    const activeState: ActiveCallState = {
      ...baseState,
      status: 'active',
      answeredAt: '2026-12-03T08:00:05.000Z',
      participants: [
        ...baseState.participants,
        {
          userId: 'user-2',
          name: 'Bob',
          avatar: null,
          micEnabled: true,
          camEnabled: true,
          screenSharing: false,
          joinedAt: '2026-12-03T08:00:05.000Z',
        },
      ],
    };
    mockCallPort.acceptCall.mockResolvedValue({
      state: activeState,
      ended: false,
      memberIds: ['user-1', 'user-2'],
    });

    const res = await gateway.handleAccept(socket, {
      callId: baseState.callId,
    });
    expect(res.success).toBe(true);
    expect(join).toHaveBeenCalledWith(CALL_ROOMS.call(baseState.callId));
    expect(roomEmitMap.get(CALL_ROOMS.user('user-1'))).toHaveBeenCalledWith(
      CALL_EVENTS.ACCEPTED,
      expect.objectContaining({
        callId: baseState.callId,
        acceptedBy: 'user-2',
      }),
    );
    expect(roomEmitMap.get(CALL_ROOMS.user('user-2'))).toHaveBeenCalledWith(
      CALL_EVENTS.CLAIMED,
      expect.objectContaining({
        callId: baseState.callId,
        claimedSocketId: 'sock-2',
      }),
    );
  });

  it('rejects WebRTC signal relay if target user is not in active call', async () => {
    const { socket } = makeSocket('user-1', 'sock-1');
    mockCallPort.getSession.mockResolvedValue(baseState);

    await expect(
      gateway.handleSignal(socket, {
        callId: baseState.callId,
        targetUserId: '33333333-3333-4333-8333-333333333333',
        signalType: 'offer',
        payload: { type: 'offer', sdp: 'v=0...' },
      }),
    ).rejects.toThrow(RealtimeAccessDeniedException);
  });

  it('maps ForbiddenException from CallPort into RealtimeAccessDeniedException', async () => {
    const { socket } = makeSocket('user-1', 'sock-1');
    mockCallPort.initiateCall.mockRejectedValue(
      new ForbiddenException('Blocked user'),
    );

    await expect(
      gateway.handleInitiate(socket, {
        conversationId: baseState.conversationId,
        callType: 'audio',
      }),
    ).rejects.toThrow(RealtimeAccessDeniedException);
  });
});

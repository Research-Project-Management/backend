import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { Server, Socket } from 'socket.io';
import type { PrismaService } from '@/core';
import type { AuthzService } from '@/modules/identity/authz';
import {
  EXPERIMENTS_EVENTS,
  EXPERIMENTS_ROOMS,
  ExperimentsGateway,
  ExperimentsRealtimeConfigService,
  ExperimentsWsGuard,
  RealtimeAccessDeniedException,
  RealtimeAuthRequiredException,
  RealtimeEventBus,
  RealtimeValidationFailedException,
  WsRateLimiter,
  classifyExperimentsEvent,
  formatExperimentRunRoom,
  formatExperimentSpaceRoom,
  type ExperimentsAccessPort,
  type RealtimeBusEnvelope,
} from '@/modules/realtime';
import {
  ExperimentsAccessAdapter,
  ExperimentsEventsBridge,
} from '@/modules/realtime/adapters/experiments';
import type { SpaceScopeService } from '@/core';
import type { WsAuthService } from '@/modules/realtime/core/auth';

describe('Experiments 2-Level Realtime Channel (Space Metadata + Run Telemetry Stream)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('formats experiment space & run stream rooms and classifies inbound rate-limit buckets', () => {
    expect(formatExperimentSpaceRoom('sp-1')).toBe('exp-space:sp-1');
    expect(formatExperimentRunRoom('sp-1', 'run-42')).toBe(
      'exp-run:sp-1:run-42',
    );
    expect(EXPERIMENTS_ROOMS.space('sp-1')).toBe('exp-space:sp-1');
    expect(EXPERIMENTS_ROOMS.run('sp-1', 'run-42')).toBe('exp-run:sp-1:run-42');

    expect(classifyExperimentsEvent(EXPERIMENTS_EVENTS.JOIN_SPACE)).toBe(
      'joinLeave',
    );
    expect(classifyExperimentsEvent(EXPERIMENTS_EVENTS.LEAVE_SPACE)).toBe(
      'joinLeave',
    );
    expect(classifyExperimentsEvent(EXPERIMENTS_EVENTS.JOIN_RUN)).toBe(
      'runStream',
    );
    expect(classifyExperimentsEvent(EXPERIMENTS_EVENTS.LEAVE_RUN)).toBe(
      'runStream',
    );
    expect(classifyExperimentsEvent('unknown:event')).toBeNull();
  });

  it('validates personal and project space read permissions in ExperimentsAccessAdapter and ExperimentsWsGuard', async () => {
    const prisma = fromPartial<PrismaService>({
      space: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          ownerUserId: 'user-1',
        }),
        findFirst: jest
          .fn()
          .mockImplementation(
            async (args: {
              where?: { OR?: Array<{ id?: string; projectId?: string }> };
            }) => {
              const id = args?.where?.OR?.[0]?.id;
              if (id === 'proj-1') {
                return {
                  id: 'space-proj-1',
                  type: 'project',
                  ownerUserId: null,
                  projectId: 'proj-1',
                };
              }
              if (id === 'other-personal') {
                return {
                  id: 'other-personal',
                  type: 'personal',
                  ownerUserId: 'user-2',
                  projectId: null,
                };
              }
              return null;
            },
          ),
      },
    });
    const projectAccess = fromPartial<AuthzService>({
      getRole: jest
        .fn()
        .mockImplementation(async (projId: string, uid: string) =>
          projId === 'proj-1' && uid === 'user-1' ? 'reviewer' : null,
        ),
      invalidateAccessCache: jest.fn().mockResolvedValue(undefined),
    });

    const spaceScope = fromPartial<SpaceScopeService>({
      resolvePersonalSpaceId: jest.fn().mockResolvedValue('personal-space-id'),
    });
    const adapter = new ExperimentsAccessAdapter(
      prisma,
      spaceScope,
      projectAccess,
    );
    await expect(
      adapter.resolveReadAccess('user-1', 'user-1'),
    ).resolves.toEqual({
      spaceId: 'personal-space-id',
      projectId: null,
    });
    await expect(
      adapter.resolveReadAccess('user-1', 'proj-1'),
    ).resolves.toEqual({
      spaceId: 'space-proj-1',
      projectId: 'proj-1',
    });
    await expect(
      adapter.resolveReadAccess('user-1', 'other-personal'),
    ).resolves.toBeNull();

    const guard = new ExperimentsWsGuard(adapter);
    const makeCtx = (
      clientData: Record<string, unknown>,
      payload: Record<string, unknown>,
    ) => {
      const client = fromPartial<Socket>({ data: clientData });
      const ctx = fromPartial<ExecutionContext>({
        switchToWs: () => ({
          getClient: () => client,
          getData: () => payload,
          getPattern: () => EXPERIMENTS_EVENTS.JOIN_SPACE,
        }),
      });
      return { ctx, client };
    };

    await expect(
      guard.canActivate(makeCtx({}, { spaceId: 'proj-1' }).ctx),
    ).rejects.toBeInstanceOf(RealtimeAuthRequiredException);

    await expect(
      guard.canActivate(
        makeCtx({ authenticated: true, userId: 'user-1' }, { spaceId: '   ' })
          .ctx,
      ),
    ).rejects.toBeInstanceOf(RealtimeValidationFailedException);

    await expect(
      guard.canActivate(
        makeCtx(
          { authenticated: true, userId: 'user-1' },
          { spaceId: 'other-personal' },
        ).ctx,
      ),
    ).rejects.toBeInstanceOf(RealtimeAccessDeniedException);

    const allowed = makeCtx(
      { authenticated: true, userId: 'user-1' },
      { spaceId: 'proj-1' },
    );
    await expect(guard.canActivate(allowed.ctx)).resolves.toBe(true);
    expect(allowed.client.data).toMatchObject({
      resolvedExperimentSpace: {
        spaceId: 'space-proj-1',
        projectId: 'proj-1',
      },
    });
  });

  it('joins/leaves space & run rooms, fans out bus events to exact rooms, and evicts revoked members from both levels', async () => {
    const bus = new RealtimeEventBus(undefined, 'subscriber');
    const accessPort: ExperimentsAccessPort = {
      resolveReadAccess: jest.fn().mockResolvedValue({
        spaceId: 'space-p1',
        projectId: 'proj-1',
      }),
      resolveProjectSpaceId: jest.fn().mockResolvedValue('space-p1'),
      invalidateProjectAccessCache: jest.fn().mockResolvedValue(undefined),
    };

    const gateway = new ExperimentsGateway(
      fromPartial<WsAuthService>({}),
      new WsRateLimiter(),
      new ExperimentsRealtimeConfigService(),
      accessPort,
      bus,
    );

    const roomEmits: Array<{
      room: string | string[];
      event: string;
      payload: unknown;
    }> = [];
    const revokedSocketEmit = jest.fn();
    const revokedSocketLeave = jest.fn();
    const otherSocketEmit = jest.fn();
    const otherSocketLeave = jest.fn();

    const remoteSockets = [
      {
        id: 'sock-revoked',
        data: { userId: 'user-kicked' },
        rooms: new Set(['exp-space:space-p1', 'exp-run:space-p1:run-9']),
        emit: revokedSocketEmit,
        leave: revokedSocketLeave,
      },
      {
        id: 'sock-stay',
        data: { userId: 'user-owner' },
        rooms: new Set(['exp-space:space-p1', 'exp-run:space-p1:run-9']),
        emit: otherSocketEmit,
        leave: otherSocketLeave,
      },
    ];

    gateway.server = fromPartial<Server>({
      local: {
        to: (room: string | string[]) => ({
          emit: (event: string, payload: unknown) => {
            roomEmits.push({ room, event, payload });
          },
        }),
        in: () => ({
          fetchSockets: jest.fn().mockResolvedValue(remoteSockets),
        }),
        fetchSockets: jest.fn().mockResolvedValue(remoteSockets),
      },
    });

    gateway.onModuleInit();

    const joinedRooms = new Set<string>();
    const client = fromPartial<Socket>({
      id: 'sock-1',
      data: {
        authenticated: true,
        userId: 'user-owner',
        resolvedExperimentSpace: { spaceId: 'space-p1', projectId: 'proj-1' },
      },
      join: jest.fn(async (r: string | string[]) => {
        if (typeof r === 'string') joinedRooms.add(r);
      }),
      leave: jest.fn(async (r: string) => {
        joinedRooms.delete(r);
      }),
    });

    const joinSpaceAck = await gateway.handleJoinSpace(client, {
      spaceId: 'proj-1',
    });
    expect(joinSpaceAck).toEqual({
      success: true,
      spaceId: 'space-p1',
      projectId: 'proj-1',
    });
    expect(joinedRooms.has('exp-space:space-p1')).toBe(true);

    const joinRunAck = await gateway.handleJoinRun(client, {
      spaceId: 'proj-1',
      runId: 'run-9',
    });
    expect(joinRunAck).toEqual({
      success: true,
      spaceId: 'space-p1',
      runId: 'run-9',
    });
    expect(joinedRooms.has('exp-run:space-p1:run-9')).toBe(true);

    // Fan-out Level 1 space event
    await bus.publish({
      type: 'experiments:space-event',
      spaceId: 'space-p1',
      event: EXPERIMENTS_EVENTS.RUN_CREATED,
      payload: { spaceId: 'space-p1', runId: 'run-9' },
    });

    // Fan-out Level 2 run stream event
    await bus.publish({
      type: 'experiments:run-stream',
      spaceId: 'space-p1',
      runId: 'run-9',
      event: EXPERIMENTS_EVENTS.RUN_METRICS,
      payload: {
        spaceId: 'space-p1',
        runId: 'run-9',
        points: [{ key: 'loss', step: 1, value: 0.42 }],
      },
    });

    expect(roomEmits).toEqual([
      {
        room: 'exp-space:space-p1',
        event: EXPERIMENTS_EVENTS.RUN_CREATED,
        payload: { spaceId: 'space-p1', runId: 'run-9' },
      },
      {
        room: 'exp-run:space-p1:run-9',
        event: EXPERIMENTS_EVENTS.RUN_METRICS,
        payload: {
          spaceId: 'space-p1',
          runId: 'run-9',
          points: [{ key: 'loss', step: 1, value: 0.42 }],
        },
      },
    ]);

    // Member removal evicts user from both space and run stream rooms
    await bus.publish({
      type: 'member:removed',
      projectId: 'proj-1',
      userId: 'user-kicked',
    });

    expect(accessPort.invalidateProjectAccessCache).toHaveBeenCalledWith(
      'proj-1',
      'user-kicked',
    );
    expect(revokedSocketEmit).toHaveBeenCalledWith(
      EXPERIMENTS_EVENTS.ACCESS_REVOKED,
      { spaceId: 'space-p1', projectId: 'proj-1' },
    );
    expect(revokedSocketLeave).toHaveBeenCalledWith('exp-space:space-p1');
    expect(revokedSocketLeave).toHaveBeenCalledWith('exp-run:space-p1:run-9');
    expect(otherSocketLeave).not.toHaveBeenCalled();

    await gateway.handleLeaveRun(client, { spaceId: 'proj-1', runId: 'run-9' });
    await gateway.handleLeaveSpace(client, { spaceId: 'proj-1' });
    expect(joinedRooms.size).toBe(0);

    gateway.onModuleDestroy();
  });

  it('coalesces high-frequency metric, log, and heartbeat bursts in ExperimentsEventsBridge', async () => {
    const published: RealtimeBusEnvelope[] = [];
    const bus = fromPartial<RealtimeEventBus>({
      publish: jest.fn(async (env: RealtimeBusEnvelope) => {
        published.push(env);
      }),
    });

    const bridge = new ExperimentsEventsBridge(bus);

    // Immediate Level-1 lifecycle forwarding
    await bridge.handleRunCreated({
      spaceId: 'sp-1',
      runId: 'r-1',
      experimentId: 'e-1',
    });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: 'experiments:space-event',
      spaceId: 'sp-1',
      event: EXPERIMENTS_EVENTS.RUN_CREATED,
    });

    // High-frequency Level-2 bursts should coalesce into single envelopes per flush
    bridge.handleRunMetricsAppended({
      spaceId: 'sp-1',
      runId: 'r-1',
      points: [{ key: 'loss', step: 1, value: 0.9 }],
    });
    bridge.handleRunMetricsAppended({
      spaceId: 'sp-1',
      runId: 'r-1',
      points: [{ key: 'loss', step: 2, value: 0.7 }],
    });
    bridge.handleRunLogsAppended({
      spaceId: 'sp-1',
      runId: 'r-1',
      entries: [{ seq: 1, level: 'info', message: 'epoch 1' }],
    });
    bridge.handleRunLogsAppended({
      spaceId: 'sp-1',
      runId: 'r-1',
      entries: [{ seq: 2, level: 'info', message: 'epoch 2' }],
    });

    // Before timer fires, nothing flushed yet
    expect(published).toHaveLength(1);

    await bridge.flushAllPendingStreams();

    const metricEnv = published.find(
      (e) =>
        e.type === 'experiments:run-stream' &&
        e.event === EXPERIMENTS_EVENTS.RUN_METRICS,
    );
    const logEnv = published.find(
      (e) =>
        e.type === 'experiments:run-stream' &&
        e.event === EXPERIMENTS_EVENTS.RUN_LOGS,
    );

    expect(metricEnv).toMatchObject({
      type: 'experiments:run-stream',
      spaceId: 'sp-1',
      runId: 'r-1',
      payload: {
        points: [
          { key: 'loss', step: 1, value: 0.9 },
          { key: 'loss', step: 2, value: 0.7 },
        ],
        overflow: false,
      },
    });
    expect(logEnv).toMatchObject({
      type: 'experiments:run-stream',
      spaceId: 'sp-1',
      runId: 'r-1',
      payload: {
        entries: [
          { seq: 1, level: 'info', message: 'epoch 1' },
          { seq: 2, level: 'info', message: 'epoch 2' },
        ],
        overflow: false,
      },
    });

    bridge.onModuleDestroy();
  });
});

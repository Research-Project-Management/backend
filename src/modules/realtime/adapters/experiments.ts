import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '@/core';
import { AccessService } from '@/modules/project/project/access';
import {
  EXPERIMENTS_DOMAIN_EVENTS,
  EXPERIMENTS_EVENTS,
  EXPERIMENTS_REALTIME_DEFAULTS,
} from '../channels/experiments/config';
import { RealtimeEventBus } from '../core/bus';
import type {
  ExperimentsAccessPort,
  ResolvedExperimentSpaceAccess,
} from '../ports/experiments';

const PERSONAL_SPACE_ALIASES: ReadonlySet<string> = new Set([
  'personal',
  'user',
  'me',
]);

@Injectable()
export class ExperimentsAccessAdapter implements ExperimentsAccessPort {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly projectAccess?: AccessService,
  ) {}

  public async resolveReadAccess(
    userId: string,
    rawSpaceId: string,
  ): Promise<ResolvedExperimentSpaceAccess | null> {
    const normalized = rawSpaceId.trim();
    if (!normalized || !userId) {
      return null;
    }

    if (
      PERSONAL_SPACE_ALIASES.has(normalized.toLowerCase()) ||
      normalized === userId
    ) {
      const existing = await this.prisma.space.findUnique({
        where: { id: userId },
        select: { id: true, ownerUserId: true },
      });
      if (existing && existing.ownerUserId && existing.ownerUserId !== userId) {
        return null;
      }
      return { spaceId: existing?.id ?? userId, projectId: null };
    }

    const space = await this.prisma.space.findFirst({
      where: { OR: [{ id: normalized }, { projectId: normalized }] },
      select: { id: true, type: true, ownerUserId: true, projectId: true },
    });

    if (!space) {
      if (this.projectAccess) {
        const role = await this.projectAccess.getRole(normalized, userId);
        if (role) {
          return { spaceId: normalized, projectId: normalized };
        }
      }
      return null;
    }

    if (space.type === 'personal') {
      return space.ownerUserId === userId
        ? { spaceId: space.id, projectId: null }
        : null;
    }

    if (!space.projectId) {
      return null;
    }

    const role = this.projectAccess
      ? await this.projectAccess.getRole(space.projectId, userId)
      : ((
          await this.prisma.projectMember.findFirst({
            where: { projectId: space.projectId, userId },
            select: { role: true },
          })
        )?.role ?? null);

    if (!role) {
      return null;
    }

    return { spaceId: space.id, projectId: space.projectId };
  }

  public async resolveProjectSpaceId(
    projectId: string,
  ): Promise<string | null> {
    const clean = projectId.trim();
    if (!clean) {
      return null;
    }
    const space = await this.prisma.space.findFirst({
      where: { projectId: clean },
      select: { id: true },
    });
    return space?.id ?? null;
  }

  public async invalidateProjectAccessCache(
    projectId: string,
    userId: string,
  ): Promise<void> {
    if (this.projectAccess) {
      await this.projectAccess.invalidateAccessCache(projectId, userId);
    }
  }
}

export interface StreamMetricPointPayload {
  key: string;
  step: number;
  value: number;
  recordedAt?: string;
}

export interface StreamLogEntryPayload {
  seq: number;
  level: string;
  message: string;
  createdAt?: string;
}

interface BufferedRunMetrics {
  spaceId: string;
  runId: string;
  points: StreamMetricPointPayload[];
  overflow: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface BufferedRunLogs {
  spaceId: string;
  runId: string;
  entries: StreamLogEntryPayload[];
  overflow: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface BufferedHeartbeat {
  spaceId: string;
  runId: string;
  timestamp: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Publisher bridge attached to Web API / Worker processes (`RealtimeClientModule`).
 * Forwards Level-1 space lifecycle events immediately and micro-batches Level-2
 * high-frequency run telemetry streams (metrics, logs, heartbeats) over a short
 * coalescing window to prevent Redis Pub/Sub & WebSocket packet storms.
 */
@Injectable()
export class ExperimentsEventsBridge implements OnModuleDestroy {
  private readonly metricBuffers = new Map<string, BufferedRunMetrics>();
  private readonly logBuffers = new Map<string, BufferedRunLogs>();
  private readonly heartbeatBuffers = new Map<string, BufferedHeartbeat>();

  constructor(private readonly realtimeBus: RealtimeEventBus) {}

  public async onModuleDestroy(): Promise<void> {
    await Promise.all([
      ...Array.from(this.metricBuffers.keys()).map((key) =>
        this.flushMetricsBuffer(key),
      ),
      ...Array.from(this.logBuffers.keys()).map((key) =>
        this.flushLogsBuffer(key),
      ),
      ...Array.from(this.heartbeatBuffers.keys()).map((key) =>
        this.flushHeartbeatBuffer(key),
      ),
    ]);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED)
  public async handleGroupChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.GROUP_CHANGED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_CREATED)
  public async handleRunCreated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.RUN_CREATED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_UPDATED)
  public async handleRunUpdated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.RUN_UPDATED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_DELETED)
  public async handleRunDeleted(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.RUN_DELETED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.SWEEP_CHANGED)
  public async handleSweepChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.SWEEP_CHANGED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED)
  public async handleArtifactChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.ARTIFACT_CHANGED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.PROTOCOL_CHANGED)
  public async handleProtocolChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.PROTOCOL_CHANGED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.CAPSULE_CHANGED)
  public async handleCapsuleChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishSpaceEvent(payload, EXPERIMENTS_EVENTS.CAPSULE_CHANGED);
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_HEARTBEAT)
  public handleRunHeartbeat(payload?: {
    spaceId?: string;
    runId?: string;
    lastHeartbeatAt?: string;
  }): void {
    const spaceId = payload?.spaceId?.trim();
    const runId = payload?.runId?.trim();
    if (!spaceId || !runId) {
      return;
    }

    const key = `${spaceId}:${runId}`;
    const timestamp = payload?.lastHeartbeatAt || new Date().toISOString();
    const existing = this.heartbeatBuffers.get(key);
    if (existing) {
      existing.timestamp = timestamp;
      return;
    }

    const timer = setTimeout(() => {
      void this.flushHeartbeatBuffer(key);
    }, EXPERIMENTS_REALTIME_DEFAULTS.streamCoalesceMs);

    this.heartbeatBuffers.set(key, {
      spaceId,
      runId,
      timestamp,
      timer,
    });
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_METRICS_APPENDED)
  public handleRunMetricsAppended(payload?: {
    spaceId?: string;
    runId?: string;
    points?: ReadonlyArray<StreamMetricPointPayload>;
  }): void {
    const spaceId = payload?.spaceId?.trim();
    const runId = payload?.runId?.trim();
    const incoming = payload?.points;
    if (
      !spaceId ||
      !runId ||
      !Array.isArray(incoming) ||
      incoming.length === 0
    ) {
      return;
    }

    const key = `${spaceId}:${runId}`;
    const maxPts = EXPERIMENTS_REALTIME_DEFAULTS.maxBufferedMetricPoints;
    const existing = this.metricBuffers.get(key);

    if (existing) {
      const remaining = maxPts - existing.points.length;
      if (remaining > 0) {
        existing.points.push(...incoming.slice(0, remaining));
      }
      if (incoming.length > remaining) {
        existing.overflow = true;
      }
      return;
    }

    const sliced = incoming.slice(0, maxPts);
    const overflow = incoming.length > maxPts;
    const timer = setTimeout(() => {
      void this.flushMetricsBuffer(key);
    }, EXPERIMENTS_REALTIME_DEFAULTS.streamCoalesceMs);

    this.metricBuffers.set(key, {
      spaceId,
      runId,
      points: [...sliced],
      overflow,
      timer,
    });
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_LOGS_APPENDED)
  public handleRunLogsAppended(payload?: {
    spaceId?: string;
    runId?: string;
    entries?: ReadonlyArray<StreamLogEntryPayload>;
  }): void {
    const spaceId = payload?.spaceId?.trim();
    const runId = payload?.runId?.trim();
    const incoming = payload?.entries;
    if (
      !spaceId ||
      !runId ||
      !Array.isArray(incoming) ||
      incoming.length === 0
    ) {
      return;
    }

    const key = `${spaceId}:${runId}`;
    const maxLogs = EXPERIMENTS_REALTIME_DEFAULTS.maxBufferedLogEntries;
    const existing = this.logBuffers.get(key);

    if (existing) {
      const remaining = maxLogs - existing.entries.length;
      if (remaining > 0) {
        existing.entries.push(...incoming.slice(0, remaining));
      }
      if (incoming.length > remaining) {
        existing.overflow = true;
      }
      return;
    }

    const sliced = incoming.slice(0, maxLogs);
    const overflow = incoming.length > maxLogs;
    const timer = setTimeout(() => {
      void this.flushLogsBuffer(key);
    }, EXPERIMENTS_REALTIME_DEFAULTS.streamCoalesceMs);

    this.logBuffers.set(key, {
      spaceId,
      runId,
      entries: [...sliced],
      overflow,
      timer,
    });
  }

  @OnEvent(EXPERIMENTS_DOMAIN_EVENTS.RUN_EVALUATIONS_APPENDED)
  public async handleRunEvaluationsAppended(payload?: {
    spaceId?: string;
    runId?: string;
    count?: number;
    kinds?: readonly string[];
  }): Promise<void> {
    const spaceId = payload?.spaceId?.trim();
    const runId = payload?.runId?.trim();
    if (!spaceId || !runId) {
      return;
    }

    await this.realtimeBus.publish({
      type: 'experiments:run-stream',
      spaceId,
      runId,
      event: EXPERIMENTS_EVENTS.RUN_EVALUATIONS,
      payload: {
        spaceId,
        runId,
        count: payload?.count ?? 0,
        kinds: payload?.kinds ? [...payload.kinds] : [],
      },
    });
  }

  public async flushAllPendingStreams(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const key of Array.from(this.metricBuffers.keys())) {
      tasks.push(this.flushMetricsBuffer(key));
    }
    for (const key of Array.from(this.logBuffers.keys())) {
      tasks.push(this.flushLogsBuffer(key));
    }
    for (const key of Array.from(this.heartbeatBuffers.keys())) {
      tasks.push(this.flushHeartbeatBuffer(key));
    }
    await Promise.all(tasks);
  }

  private async flushHeartbeatBuffer(key: string): Promise<void> {
    const buf = this.heartbeatBuffers.get(key);
    if (!buf) {
      return;
    }
    clearTimeout(buf.timer);
    this.heartbeatBuffers.delete(key);

    await this.realtimeBus.publish({
      type: 'experiments:space-event',
      spaceId: buf.spaceId,
      event: EXPERIMENTS_EVENTS.RUN_HEARTBEAT,
      payload: {
        spaceId: buf.spaceId,
        runId: buf.runId,
        lastHeartbeatAt: buf.timestamp,
      },
    });
  }

  private async flushMetricsBuffer(key: string): Promise<void> {
    const buf = this.metricBuffers.get(key);
    if (!buf) {
      return;
    }
    clearTimeout(buf.timer);
    this.metricBuffers.delete(key);

    await Promise.all([
      this.realtimeBus.publish({
        type: 'experiments:run-stream',
        spaceId: buf.spaceId,
        runId: buf.runId,
        event: EXPERIMENTS_EVENTS.RUN_METRICS,
        payload: {
          spaceId: buf.spaceId,
          runId: buf.runId,
          points: buf.points,
          overflow: buf.overflow,
        },
      }),
      this.realtimeBus.publish({
        type: 'experiments:space-event',
        spaceId: buf.spaceId,
        event: EXPERIMENTS_EVENTS.RUN_HEARTBEAT,
        payload: {
          spaceId: buf.spaceId,
          runId: buf.runId,
          lastHeartbeatAt: new Date().toISOString(),
        },
      }),
    ]);
  }

  private async flushLogsBuffer(key: string): Promise<void> {
    const buf = this.logBuffers.get(key);
    if (!buf) {
      return;
    }
    clearTimeout(buf.timer);
    this.logBuffers.delete(key);

    await Promise.all([
      this.realtimeBus.publish({
        type: 'experiments:run-stream',
        spaceId: buf.spaceId,
        runId: buf.runId,
        event: EXPERIMENTS_EVENTS.RUN_LOGS,
        payload: {
          spaceId: buf.spaceId,
          runId: buf.runId,
          entries: buf.entries,
          overflow: buf.overflow,
        },
      }),
      this.realtimeBus.publish({
        type: 'experiments:space-event',
        spaceId: buf.spaceId,
        event: EXPERIMENTS_EVENTS.RUN_HEARTBEAT,
        payload: {
          spaceId: buf.spaceId,
          runId: buf.runId,
          lastHeartbeatAt: new Date().toISOString(),
        },
      }),
    ]);
  }

  private async publishSpaceEvent(
    payload: Record<string, unknown> | undefined,
    event: string,
  ): Promise<void> {
    if (
      !payload ||
      typeof payload.spaceId !== 'string' ||
      payload.spaceId.trim().length === 0
    ) {
      return;
    }

    await this.realtimeBus.publish({
      type: 'experiments:space-event',
      spaceId: payload.spaceId.trim(),
      event,
      payload,
    });
  }
}

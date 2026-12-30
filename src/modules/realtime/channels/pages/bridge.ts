import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { DefaultEventsMap, RemoteSocket, Server } from 'socket.io';
import {
  type ExternalTextSyncPolicy,
  LiveCollaborationPort,
  LivePresenceUser,
  type RelativeRangeBatchItem,
  type ResolvedLineColRange,
  type ResolvedRelativeRange,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { RealtimeEventBus } from '../../core/bus';
import { PAGES_EVENTS, PAGES_ROOMS } from './config';
import type { ClientSocketData, CursorPosition } from './types';
import { PresenceMapper, RoomPresenceStore } from './presence';
import { PagesGateway } from './gateway';
import { YjsService } from './yjs/engine';
import { RealtimeAccessService } from './access';
import { RolePolicy, Role } from '@/modules/identity/authz';

export interface MemberRemovedPayload {
  spaceId?: string;
  projectId?: string;
  userId?: string;
  entityId?: string;
  oldValue?: string;
  targetUserId?: string;
}

export interface MemberUpdatedPayload {
  spaceId?: string;
  projectId?: string;
  userId?: string;
  role?: string;
  newRole?: string;
  entityId?: string;
  newValue?: string;
  targetUserId?: string;
  metadata?: { targetId?: string; oldRole?: string; newRole?: string };
}

type ManagedSocket = RemoteSocket<DefaultEventsMap, ClientSocketData>;

function toCursorRecord(
  cursor: CursorPosition | null | undefined,
): Record<string, unknown> | null {
  if (!cursor) return null;
  return {
    row: cursor.row,
    column: cursor.column,
    ...(cursor.selection !== undefined ? { selection: cursor.selection } : {}),
  };
}

@Injectable()
export class LiveCollaborationAdapter extends LiveCollaborationPort {
  private readonly logger = new Logger(LiveCollaborationAdapter.name);

  constructor(
    private readonly yjs: YjsService,
    private readonly rooms: RoomPresenceStore,
    @Optional()
    private readonly gateway?: PagesGateway,
  ) {
    super();
  }

  async applyExternalText(
    projectId: string,
    docId: string,
    text: string,
    policy: ExternalTextSyncPolicy,
  ): Promise<boolean> {
    const { active, frame } = await this.yjs.applyExternalTextAndSyncRedis(
      projectId,
      docId,
      text,
      policy,
    );
    if (!active) return false;
    if (frame && this.gateway?.server) {
      this.gateway.server
        .to(PAGES_ROOMS.doc(projectId, docId))
        .emit(PAGES_EVENTS.YJS_SYNC_UPDATE, {
          spaceId: projectId,
          docId,
          data: frame,
        });
    }
    return true;
  }

  async resolveRelativeRange(
    projectId: string,
    docId: string,
    anchorStart: Uint8Array,
    anchorEnd?: Uint8Array | null,
    targetText?: string,
  ): Promise<ResolvedRelativeRange | null> {
    if (typeof this.yjs.resolveRelativeRange !== 'function') {
      return null;
    }
    return await this.yjs.resolveRelativeRange(
      projectId,
      docId,
      anchorStart,
      anchorEnd,
      targetText,
    );
  }

  override async resolveRelativeRangesBatch(
    projectId: string,
    docId: string,
    items: ReadonlyArray<RelativeRangeBatchItem>,
    targetText?: string,
  ): Promise<Map<string, ResolvedLineColRange>> {
    if (typeof this.yjs.resolveRelativeRangesBatch === 'function') {
      return await this.yjs.resolveRelativeRangesBatch(
        projectId,
        docId,
        items,
        targetText,
      );
    }
    return await super.resolveRelativeRangesBatch(
      projectId,
      docId,
      items,
      targetText,
    );
  }

  async getPresence(
    projectId: string,
    docId: string | null,
  ): Promise<LivePresenceUser[]> {
    const sessions = docId
      ? await this.rooms.getDocSessions(projectId, docId)
      : await this.rooms.getProjectSessions(projectId);

    return sessions.map((p) => ({
      id: p.userId,
      userId: p.userId,
      name: p.name ?? 'Collaborator',
      color: p.color ?? '#3B82F6',
      avatar: p.avatar ?? null,
      fileId: p.activeDocId ?? null,
      cursor: toCursorRecord(p.cursor),
      lastSeen: p.lastHeartbeat,
    }));
  }

  async flushDocs(projectId: string, docIds: string[]): Promise<string[]> {
    if (!docIds || docIds.length === 0) {
      return await this.yjs.flushProjectDocs(projectId);
    }

    const flushed = new Set<string>();
    for (const docId of docIds) {
      if (!this.yjs.isActive(projectId, docId)) continue;
      try {
        await this.yjs.flushDoc(projectId, docId);
        if (!this.yjs.hasUnflushedChanges?.(projectId, docId)) {
          flushed.add(docId);
        } else {
          this.logger.warn(
            `Explicit flushDoc left unflushed changes pending retry (projectId=${projectId}, docId=${docId})`,
          );
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Explicit flushDocs failed (projectId=${projectId}, docId=${docId}, error=${message})`,
          err instanceof Error ? err.stack : undefined,
        );
      }
    }
    return Array.from(flushed);
  }

  async evictDoc(projectId: string, docId: string): Promise<void> {
    if (this.gateway?.server) {
      const room = PAGES_ROOMS.doc(projectId, docId);
      this.gateway.server.to(room).emit(PAGES_EVENTS.DOC_EVICTED, {
        projectId,
        spaceId: projectId,
        docId,
      });
      if (typeof this.gateway.server.in === 'function') {
        try {
          const sockets = await this.gateway.server.in(room).fetchSockets();
          for (const socket of sockets) {
            const socketData = socket.data as ClientSocketData | undefined;
            if (socketData?.activeDocId === docId) {
              socketData.activeDocId = null;
            }
            socket.leave(room);
            await this.rooms
              .leaveDocRoom(projectId, docId, socket.id)
              .catch(() => undefined);
          }
        } catch (err: unknown) {
          this.logger.warn(
            `Room socket kick failed during evictDoc (projectId=${projectId}, docId=${docId}, error=${(err as Error)?.message})`,
          );
        }
      }
    }
    await this.yjs.evictDoc(projectId, docId, { skipFlush: true });
  }
}

@Injectable()
export class PagesDomainEventsListener
  implements OnModuleInit, OnModuleDestroy
{
  private unsubscribeBus?: () => void;

  constructor(
    @Optional() private readonly pagesGateway?: PagesGateway,
    @Optional() private readonly realtimeBus?: RealtimeEventBus,
  ) {}

  public onModuleInit(): void {
    if (!this.realtimeBus) {
      return;
    }

    this.unsubscribeBus = this.realtimeBus.subscribe((envelope) => {
      if (envelope.type === 'pages:project-event') {
        this.pagesGateway?.broadcastToProjectLocal(
          envelope.spaceId,
          envelope.event,
          envelope.payload,
        );
      }
    });
  }

  public onModuleDestroy(): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = undefined;
  }
}

@Injectable()
export class AccessRevocationListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AccessRevocationListener.name);
  private unsubscribeBus?: () => void;

  constructor(
    private readonly realtimeAccess: RealtimeAccessService,
    private readonly gateway: PagesGateway,
    @Optional() private readonly roomStore?: RoomPresenceStore,
    @Optional() private readonly yjs?: YjsService,
    @Optional() private readonly realtimeBus?: RealtimeEventBus,
  ) {}

  public onModuleInit(): void {
    if (!this.realtimeBus) {
      return;
    }

    this.unsubscribeBus = this.realtimeBus.subscribe(async (envelope) => {
      if (envelope.type === 'member:removed') {
        await this.handleMemberRemoved({
          spaceId: envelope.spaceId,
          projectId: envelope.projectId,
          userId: envelope.userId,
        });
      } else if (envelope.type === 'member:updated') {
        await this.handleMemberUpdated({
          spaceId: envelope.spaceId,
          projectId: envelope.projectId,
          userId: envelope.userId,
          role: envelope.role,
        });
      } else if (envelope.type === 'ownership:transferred') {
        this.handleOwnershipTransferred({
          spaceId: envelope.spaceId,
          projectId: envelope.projectId,
          previousOwnerId: envelope.previousOwnerId,
          newOwnerId: envelope.newOwnerId,
        });
      } else if (envelope.type === 'project:deleted') {
        await this.handleProjectDeleted({
          spaceId: envelope.spaceId,
          projectId: envelope.projectId,
        });
      }
    });
  }

  public onModuleDestroy(): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = undefined;
  }

  private async fetchProjectSockets(
    server: Server,
    spaceId: string,
  ): Promise<ManagedSocket[]> {
    const localServer = server.local ?? server;
    const projectRoom = PAGES_ROOMS.project(spaceId);
    if (typeof localServer.in === 'function') {
      return (await localServer
        .in(projectRoom)
        .fetchSockets()) as ManagedSocket[];
    }
    if (typeof localServer.fetchSockets === 'function') {
      return (await localServer.fetchSockets()) as ManagedSocket[];
    }
    return [];
  }

  public async handleMemberRemoved(event: MemberRemovedPayload): Promise<void> {
    const projectId = event.spaceId || event.projectId || event.entityId;
    const userId = event.userId || event.targetUserId || event.oldValue;

    if (!projectId || !userId) {
      return;
    }

    this.logger.log(
      `Handling project.member_removed for user ${userId} in project ${projectId}`,
    );

    this.realtimeAccess.evictCache(projectId, userId);

    try {
      const server = this.gateway?.server;
      if (!server) return;

      const sockets = await this.fetchProjectSockets(server, projectId);
      for (const socket of sockets) {
        const clientUserId = socket.data?.userId;
        const clientSpaceId = socket.data?.spaceId;

        if (clientUserId === userId && clientSpaceId === projectId) {
          socket.emit(PAGES_EVENTS.ACCESS_REVOKED, { spaceId: projectId });

          const activeDocId = socket.data?.activeDocId;
          if (activeDocId) {
            this.gateway.broadcastToDoc?.(
              projectId,
              activeDocId,
              PAGES_EVENTS.USER_LEFT_DOC,
              PresenceMapper.toLeavePresence(userId, socket.id),
              socket.id,
            );
          }

          this.gateway.broadcastToProject?.(
            projectId,
            PAGES_EVENTS.USER_LEFT_PROJECT,
            PresenceMapper.toLeavePresence(userId, socket.id),
            socket.id,
          );

          if (this.roomStore) {
            await this.roomStore
              .removeProjectSession(projectId, socket.id)
              .catch(() => null);
          }

          socket.leave(PAGES_ROOMS.project(projectId));
          if (activeDocId) {
            socket.leave(PAGES_ROOMS.doc(projectId, activeDocId));
          }

          socket.data.spaceId = null;
          socket.data.activeDocId = null;

          if (activeDocId && this.yjs) {
            const docRoom = server.sockets?.adapter?.rooms?.get(
              PAGES_ROOMS.doc(projectId, activeDocId),
            );
            if (!docRoom || docRoom.size === 0) {
              await this.yjs
                .evictDoc(projectId, activeDocId)
                .catch((err: unknown) =>
                  this.logger.warn(
                    `evictDoc failed on member removal (projectId=${projectId}, docId=${activeDocId}, error=${(err as Error)?.message})`,
                  ),
                );
            } else {
              await this.yjs
                .flushDoc(projectId, activeDocId)
                .catch((err: unknown) =>
                  this.logger.warn(
                    `flushDoc failed on member removal (projectId=${projectId}, docId=${activeDocId}, error=${(err as Error)?.message})`,
                  ),
                );
            }
          }

          this.logger.log(
            `Evicted socket ${socket.id} (user ${userId}) from project ${projectId} due to membership removal`,
          );
        }
      }
    } catch (err: unknown) {
      this.logger.error(
        `Failed to evict sockets for removed member ${userId} in project ${projectId}: ${(err as Error)?.message}`,
      );
    }
  }

  public async handleMemberUpdated(event: MemberUpdatedPayload): Promise<void> {
    const projectId = event.spaceId || event.projectId || event.entityId;
    const userId =
      event.userId || event.targetUserId || event.metadata?.targetId;
    const newRole =
      event.newRole || event.role || event.metadata?.newRole || event.newValue;

    if (!projectId || !userId) {
      return;
    }

    this.logger.log(
      `Handling project.member_updated for user ${userId} in project ${projectId} (newRole: ${newRole ?? 'unspecified'})`,
    );

    this.realtimeAccess.evictCache(projectId, userId);

    try {
      const server = this.gateway?.server;
      if (!server) return;

      const freshAccess =
        typeof this.realtimeAccess.getProjectAccess === 'function'
          ? await this.realtimeAccess
              .getProjectAccess(projectId, userId)
              .catch(() => null)
          : null;
      const resolvedCanWrite =
        freshAccess !== null
          ? freshAccess.canWrite
          : newRole
            ? RolePolicy.satisfiesMinRole(
                newRole.toLowerCase() as Role,
                Role.CONTRIBUTOR,
              )
            : undefined;
      const resolvedRole = newRole ?? freshAccess?.role;

      const sockets = await this.fetchProjectSockets(server, projectId);
      for (const socket of sockets) {
        if (
          socket.data?.userId === userId &&
          socket.data?.spaceId === projectId
        ) {
          socket.emit(PAGES_EVENTS.ACCESS_UPDATED, {
            spaceId: projectId,
            userId,
            role: resolvedRole,
            canWrite: resolvedCanWrite,
          });
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to notify sockets for updated member ${userId} in project ${projectId}: ${(err as Error)?.message}`,
      );
    }
  }

  public handleOwnershipTransferred(event: {
    spaceId?: string;
    projectId?: string;
    previousOwnerId?: string;
    newOwnerId?: string;
  }): void {
    const scopeId = event?.spaceId || event?.projectId;
    if (!scopeId) return;
    if (event.previousOwnerId) {
      this.realtimeAccess.evictCache(scopeId, event.previousOwnerId);
    }
    if (event.newOwnerId) {
      this.realtimeAccess.evictCache(scopeId, event.newOwnerId);
    }
  }

  public async handleProjectDeleted(event: {
    spaceId?: string;
    projectId?: string;
    entityId?: string;
  }): Promise<void> {
    const projectId = event?.spaceId || event?.projectId || event?.entityId;
    if (!projectId) return;
    this.realtimeAccess.evictCache(projectId);
    try {
      const server = this.gateway?.server;
      if (server) {
        const sockets = await this.fetchProjectSockets(server, projectId);
        for (const socket of sockets) {
          if (socket.data?.spaceId === projectId) {
            socket.emit(PAGES_EVENTS.ACCESS_REVOKED, {
              spaceId: projectId,
              reason: 'project_deleted',
            });
            const docId = socket.data?.activeDocId;
            if (this.roomStore) {
              await this.roomStore
                .removeProjectSession(projectId, socket.id)
                .catch(() => null);
            }
            socket.leave(PAGES_ROOMS.project(projectId));
            if (docId) {
              socket.leave(PAGES_ROOMS.doc(projectId, docId));
            }
            socket.data.spaceId = null;
            socket.data.activeDocId = null;
          }
        }
      }
      if (this.yjs) {
        if (typeof this.yjs.evictProjectDocs === 'function') {
          await this.yjs.evictProjectDocs(projectId, { skipFlush: true });
        } else if (typeof this.yjs.flushProjectDocs === 'function') {
          await this.yjs.flushProjectDocs(projectId).catch(() => []);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed project.deleted socket cleanup for ${projectId}: ${(err as Error)?.message}`,
      );
    }
  }
}

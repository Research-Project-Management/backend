import { Injectable, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '@/core';
import { PAGES_DOMAIN_EVENTS, PAGES_EVENTS } from '../channels/pages/config';
import { RealtimeEventBus } from '../core/bus';

export interface MemberUpdatedEventPayload {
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

@Injectable()
export class PagesEventsPublisher {
  constructor(
    private readonly realtimeBus: RealtimeEventBus,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private async resolveSpaceId(event: {
    spaceId?: string;
    projectId?: string;
  }): Promise<string | null> {
    if (event.spaceId) return event.spaceId;
    if (!event.projectId || !this.prisma?.space?.findFirst) return null;
    const space = await this.prisma.space.findFirst({
      where: { projectId: event.projectId },
      select: { id: true },
    });
    return space?.id ?? null;
  }

  @OnEvent(PAGES_DOMAIN_EVENTS.FILE_TREE_CHANGE)
  public async handleFileTreeChangeEvent(payload?: {
    spaceId?: string;
    projectId?: string;
    change?: { action: string; node: unknown };
  }): Promise<void> {
    if (!payload?.change) {
      return;
    }
    const spaceId = await this.resolveSpaceId(payload);
    if (!spaceId) return;

    await this.realtimeBus.publish({
      type: 'pages:project-event',
      spaceId,
      event: PAGES_EVENTS.FILE_TREE_UPDATE,
      payload: payload.change,
    });
  }

  @OnEvent(PAGES_DOMAIN_EVENTS.PROJECT_EVENT)
  public async handleProjectEvent(payload?: {
    spaceId?: string;
    projectId?: string;
    event?: string;
    payload?: unknown;
  }): Promise<void> {
    if (!payload?.event) {
      return;
    }
    const spaceId = await this.resolveSpaceId(payload);
    if (!spaceId) return;

    await this.realtimeBus.publish({
      type: 'pages:project-event',
      spaceId,
      event: payload.event,
      payload: payload.payload,
    });
  }

  @OnEvent('project.member_updated')
  public async handleMemberUpdated(
    event?: MemberUpdatedEventPayload,
  ): Promise<void> {
    if (!event) {
      return;
    }

    const projectId = event.projectId || event.entityId;
    const userId =
      event.userId || event.targetUserId || event.metadata?.targetId;
    const role =
      event.newRole || event.role || event.metadata?.newRole || event.newValue;

    const spaceId = await this.resolveSpaceId({
      spaceId: event.spaceId,
      projectId,
    });
    if (!spaceId || !userId) {
      return;
    }

    await this.realtimeBus.publish({
      type: 'member:updated',
      spaceId,
      ...(projectId ? { projectId } : {}),
      userId,
      ...(role ? { role } : {}),
    });
  }

  @OnEvent('project.ownership_transferred')
  public async handleOwnershipTransferred(event?: {
    spaceId?: string;
    projectId?: string;
    previousOwnerId?: string;
    newOwnerId?: string;
  }): Promise<void> {
    if (!event?.projectId && !event?.spaceId) {
      return;
    }

    const spaceId = await this.resolveSpaceId(event);
    if (!spaceId) return;

    await this.realtimeBus.publish({
      type: 'ownership:transferred',
      spaceId,
      ...(event.projectId ? { projectId: event.projectId } : {}),
      previousOwnerId: event.previousOwnerId,
      newOwnerId: event.newOwnerId,
    });
  }

  @OnEvent('project.deleted')
  public async handleProjectDeleted(event?: {
    spaceId?: string;
    projectId?: string;
    entityId?: string;
  }): Promise<void> {
    const projectId = event?.projectId || event?.entityId;
    const spaceId = await this.resolveSpaceId({
      spaceId: event?.spaceId,
      projectId,
    });
    if (!spaceId) {
      return;
    }

    await this.realtimeBus.publish({
      type: 'project:deleted',
      spaceId,
      ...(projectId ? { projectId } : {}),
    });
  }
}

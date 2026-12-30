import { Injectable, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService, isUuid } from '@/core';
import { AuthzService } from '@/modules/identity/authz';
import { WORK_ITEMS_EVENTS } from '../channels/work-items/config';
import { RealtimeEventBus } from '../core/bus';
import type { WorkItemsAccessPort } from '../ports/work-items';

@Injectable()
export class WorkItemsAccessAdapter implements WorkItemsAccessPort {
  constructor(private readonly accessService: AuthzService) {}

  public async getRole(
    projectId: string,
    userId: string,
  ): Promise<string | null> {
    return this.accessService.getRole(projectId, userId);
  }

  public async invalidateAccessCache(
    projectId: string,
    userId: string,
  ): Promise<void> {
    await this.accessService.invalidateAccessCache(projectId, userId);
  }
}

@Injectable()
export class WorkItemsEventsBridge {
  constructor(
    private readonly realtimeBus: RealtimeEventBus,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  @OnEvent('work-item.created')
  public async handleWorkItemCreated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.CREATED);
  }

  @OnEvent('work-item.duplicated')
  public async handleWorkItemDuplicated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.CREATED);
  }

  @OnEvent('work-item.state.changed')
  public async handleWorkItemStateChanged(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.STATE_CHANGED);
  }

  @OnEvent('work-item.updated')
  public async handleWorkItemUpdated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.UPDATED);
  }

  @OnEvent('work-item.archived')
  public async handleWorkItemArchived(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.UPDATED);
  }

  @OnEvent('work-item.restored')
  public async handleWorkItemRestored(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.UPDATED);
  }

  @OnEvent('work-item.bulk-archived')
  public async handleWorkItemBulkArchived(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.UPDATED);
  }

  @OnEvent('work-item.bulk-restored')
  public async handleWorkItemBulkRestored(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.UPDATED);
  }

  @OnEvent('work-item.deleted')
  public async handleWorkItemDeleted(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.DELETED);
  }

  @OnEvent('state.*')
  public async handleStateUpdated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.STATE_UPDATED);
  }

  @OnEvent('work-item.bulk-updated')
  public async handleWorkItemBulkUpdated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.BULK_UPDATED);
  }

  @OnEvent('work-item.bulk-deleted')
  public async handleWorkItemBulkDeleted(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.BULK_DELETED);
  }

  @OnEvent('comment.created')
  public async handleCommentCreated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.COMMENT_CREATED);
  }

  @OnEvent('comment.updated')
  public async handleCommentUpdated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.COMMENT_UPDATED);
  }

  @OnEvent('comment.deleted')
  public async handleCommentDeleted(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(payload, WORK_ITEMS_EVENTS.COMMENT_DELETED);
  }

  @OnEvent('attachment.created')
  public async handleAttachmentCreated(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(
      payload,
      WORK_ITEMS_EVENTS.ATTACHMENT_CREATED,
    );
  }

  @OnEvent('attachment.deleted')
  public async handleAttachmentDeleted(
    payload?: Record<string, unknown>,
  ): Promise<void> {
    await this.publishWorkItemEvent(
      payload,
      WORK_ITEMS_EVENTS.ATTACHMENT_DELETED,
    );
  }

  @OnEvent('project.member_removed')
  public async handleMemberRemoved(event: {
    spaceId?: string;
    projectId?: string;
    entityId?: string;
    userId?: string;
    targetUserId?: string;
    oldValue?: string;
  }): Promise<void> {
    const projectId = event?.projectId || event?.entityId;
    const userId = event?.userId || event?.targetUserId || event?.oldValue;
    const spaceId =
      event?.spaceId ||
      (projectId && this.prisma?.space?.findFirst
        ? (
            await this.prisma.space.findFirst({
              where: { projectId },
              select: { id: true },
            })
          )?.id
        : undefined);
    if (!spaceId || !userId) {
      return;
    }

    await this.realtimeBus.publish({
      type: 'member:removed',
      spaceId,
      ...(projectId ? { projectId } : {}),
      userId,
    });
  }

  private async resolveSpaceId(
    payload: Record<string, unknown>,
  ): Promise<string | null> {
    if (typeof payload.spaceId === 'string' && payload.spaceId.length > 0) {
      return payload.spaceId;
    }
    if (typeof payload.projectId === 'string' && payload.projectId.length > 0) {
      if (this.prisma?.space?.findFirst) {
        const space = await this.prisma.space
          .findFirst({
            where: { projectId: payload.projectId },
            select: { id: true },
          })
          .catch((_err) => null);
        return space?.id ?? null;
      }
      return null;
    }

    const workItemId =
      typeof payload.workItemId === 'string'
        ? payload.workItemId
        : payload.entityType === 'work_item' &&
            typeof payload.entityId === 'string'
          ? payload.entityId
          : null;

    if (workItemId && isUuid(workItemId) && this.prisma?.workItem?.findUnique) {
      const item = await this.prisma.workItem
        .findUnique({
          where: { id: workItemId },
          select: { spaceId: true },
        })
        .catch((_err) => null);
      if (item?.spaceId) {
        return item.spaceId;
      }
    }

    return null;
  }

  private async publishWorkItemEvent(
    payload: Record<string, unknown> | undefined,
    event: string,
  ): Promise<void> {
    if (!payload) return;
    const spaceId = await this.resolveSpaceId(payload);
    if (!spaceId) {
      return;
    }

    const { projectId: _legacyProjectId, ...restPayload } = payload;
    await this.realtimeBus.publish({
      type: 'work-item:event',
      spaceId,
      event,
      payload: { ...restPayload, spaceId },
    });
  }
}

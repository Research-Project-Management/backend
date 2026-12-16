import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { StatusUpdateRepository } from './status-update.repository';
import { CreateProjectStatusUpdateDto } from './dto/create-status-update.dto';
import { UpdateProjectStatusUpdateDto } from './dto/update-status-update.dto';
import { RedisCacheService } from '@/core';
import { Role } from '@/modules/identity/authz';
import { CACHE_KEYS } from '@/modules/project/project/core/constants/cache.constant';

@Injectable()
export class StatusUpdateService {
  constructor(
    private readonly repo: StatusUpdateRepository,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private async invalidateOverviewCache(projectId: string): Promise<void> {
    if (!this.cache) return;
    try {
      await Promise.all([
        this.cache.del(CACHE_KEYS.overview(projectId)),
        this.cache.del(CACHE_KEYS.detail(projectId)),
      ]);
    } catch (_err) {
      // Best-effort cache invalidation
    }
  }

  private async emitTimelineUpdated(projectId: string): Promise<void> {
    if (!this.eventEmitter) return;
    let list: Awaited<
      ReturnType<StatusUpdateRepository['findManyByProjectId']>
    > = [];
    try {
      list = await this.repo.findManyByProjectId(projectId);
    } catch (_err) {
      // Best-effort status update read before timeline digest emission
      return;
    }
    const events = list.slice(0, 25).map((item) => {
      const title = `Project status: ${item.status}`;
      const authorName = item.createdBy?.profile?.name?.trim();
      const rawMsg = item.message?.trim() || title;
      const summary = authorName ? `${rawMsg} (by ${authorName})` : rawMsg;
      return {
        source_id: item.id,
        source_type: 'project_doc',
        title,
        effective_at: item.createdAt.toISOString(),
        summary,
        lifecycle_status: 'active',
      };
    });
    this.eventEmitter.emit('project.timeline.updated', { projectId, events });
  }

  private mapStatusUpdate(item: {
    id: string;
    spaceId: string;
    status: string;
    message: string;
    createdById: string;
    createdAt: Date;
    updatedAt: Date;
    createdBy: {
      id: string;
      profile?: { name?: string | null; avatar?: string | null } | null;
    };
  }) {
    const avatarUrl = item.createdBy.profile?.avatar ?? null;
    return {
      id: item.id,
      spaceId: item.spaceId,
      status: item.status,
      message: item.message,
      createdById: item.createdById,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      author: {
        id: item.createdBy.id,
        name: item.createdBy.profile?.name ?? 'User',
        avatar: avatarUrl,
        avatarUrl,
      },
    };
  }

  async getUpdates(projectId: string) {
    const list = await this.repo.findManyByProjectId(projectId);
    return list.map((item) => this.mapStatusUpdate(item));
  }

  async getLatestUpdate(projectId: string) {
    const item = await this.repo.findLatestByProjectId(projectId);
    if (!item) return null;

    return this.mapStatusUpdate(item);
  }

  async createUpdate(
    projectId: string,
    userId: string,
    dto: CreateProjectStatusUpdateDto,
  ) {
    const item = await this.repo.create(projectId, userId, dto);
    await this.invalidateOverviewCache(projectId);
    void this.emitTimelineUpdated(projectId);
    return this.mapStatusUpdate(item);
  }

  async updateUpdate(
    spaceId: string,
    updateId: string,
    dto: UpdateProjectStatusUpdateDto,
    actorId?: string,
    actorRole?: string,
  ) {
    const existing = await this.repo.findById(updateId);
    if (!existing || existing.spaceId !== spaceId) {
      throw new NotFoundException(
        `Status update "${updateId}" not found in space "${spaceId}"`,
      );
    }

    if (
      actorId &&
      existing.createdById &&
      existing.createdById !== actorId &&
      actorRole !== Role.OWNER
    ) {
      throw new ForbiddenException(
        'Only the author or project owner can edit this status update',
      );
    }

    const item = await this.repo.update(updateId, dto);
    await this.invalidateOverviewCache(spaceId);
    void this.emitTimelineUpdated(spaceId);
    return this.mapStatusUpdate(item);
  }

  async deleteUpdate(
    spaceId: string,
    updateId: string,
    actorId?: string,
    actorRole?: string,
  ) {
    const existing = await this.repo.findById(updateId);
    if (!existing || existing.spaceId !== spaceId) {
      throw new NotFoundException(
        `Status update "${updateId}" not found in space "${spaceId}"`,
      );
    }

    if (
      actorId &&
      existing.createdById &&
      existing.createdById !== actorId &&
      actorRole !== Role.OWNER
    ) {
      throw new ForbiddenException(
        'Only the author or project owner can delete this status update',
      );
    }

    await this.repo.delete(updateId);
    await this.invalidateOverviewCache(spaceId);
    void this.emitTimelineUpdated(spaceId);
    return { success: true };
  }
}

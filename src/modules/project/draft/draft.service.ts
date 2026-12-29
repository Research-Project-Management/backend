import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DraftRepository } from './draft.repository';
import { RolePolicy, Role } from '@/modules/identity/authz';
import { CoreService } from '@/modules/project/work-item/core/core.service';
import {
  CreateDraftDto,
  UpdateDraftDto,
  PublishDraftDto,
  QueryDraftDto,
} from './dto/draft.dto';

@Injectable()
export class DraftService {
  private readonly logger = new Logger(DraftService.name);
  private readonly publishingDraftIds = new Set<string>();

  constructor(
    private readonly draftRepository: DraftRepository,
    private readonly coreService: CoreService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  private async assertSpaceAccess(
    spaceId: string | undefined | null,
    userId: string,
    requireWrite = false,
  ): Promise<void> {
    if (!spaceId) return;
    if (typeof this.draftRepository.verifySpaceMembership !== 'function') {
      return;
    }
    const role = await this.draftRepository.verifySpaceMembership(
      spaceId,
      userId,
    );
    if (!role) {
      throw new ForbiddenException(
        'Access denied: You are not a member of the target space',
      );
    }
    if (
      requireWrite &&
      !RolePolicy.satisfiesMinRole(role as Role, Role.CONTRIBUTOR)
    ) {
      throw new ForbiddenException(
        'Reviewers cannot publish work items into this project',
      );
    }
  }

  async createDraft(createDraftDto: CreateDraftDto, authorId: string) {
    await this.assertSpaceAccess(createDraftDto.spaceId, authorId, false);
    const draft = await this.draftRepository.create(createDraftDto, authorId);
    this.eventEmitter?.emit('draft.created', {
      draftId: draft.id,
      authorId,
      projectId: draft.projectId,
    });
    return draft;
  }

  async getDraft(id: string, authorId: string) {
    const draft = await this.draftRepository.findById(id, authorId);
    if (!draft) {
      throw new NotFoundException(`Draft ${id} not found`);
    }
    return draft;
  }

  async getUserDrafts(authorId: string, queryDraftDto: QueryDraftDto) {
    const page = Number(queryDraftDto.page) || 1;
    const limit = Number(queryDraftDto.limit) || 50;
    const skip = (page - 1) * limit;

    const result = await this.draftRepository.findUserDrafts(
      authorId,
      { spaceId: queryDraftDto.spaceId, search: queryDraftDto.search },
      skip,
      limit,
    );

    return {
      ...result,
      isEmpty: result.drafts.length === 0,
    };
  }

  async updateDraft(
    id: string,
    updateDraftDto: UpdateDraftDto,
    authorId: string,
  ) {
    await this.getDraft(id, authorId);
    await this.assertSpaceAccess(updateDraftDto.spaceId, authorId, false);
    return this.draftRepository.update(id, authorId, updateDraftDto);
  }

  async publishDraft(
    id: string,
    publishDraftDto: PublishDraftDto,
    authorId: string,
  ) {
    if (this.publishingDraftIds.has(id)) {
      throw new ConflictException('Draft is already being published');
    }
    this.publishingDraftIds.add(id);
    try {
      const draft = await this.getDraft(id, authorId);

      const targetSpaceId = publishDraftDto.spaceId || draft.spaceId;
      const targetProjectId = targetSpaceId
        ? await this.draftRepository.resolveProjectIdForSpace(
            targetSpaceId,
            authorId,
          )
        : null;
      if (!targetProjectId) {
        throw new BadRequestException(
          'A project Space is required to publish a draft into a work item',
        );
      }
      await this.assertSpaceAccess(targetSpaceId, authorId, true);

      const title = publishDraftDto.title || draft.title || 'Untitled';

      const targetColumn =
        publishDraftDto.columnId || draft.columnId || 'backlog';

      const result = await this.coreService.createWorkItem(
        targetProjectId,
        authorId,
        {
          title,
          content: draft.content || draft.description || '',
          description: draft.description || draft.content || '',
          columnId: targetColumn,
          priority: publishDraftDto.priority || draft.priority,
          startDate: draft.startDate
            ? draft.startDate.toISOString()
            : undefined,
          dueDate: draft.dueDate ? draft.dueDate.toISOString() : undefined,
          labels: draft.labels,
          assigneeId: draft.assigneeId || undefined,
          assigneeIds: Array.isArray(draft.assigneeIds)
            ? (draft.assigneeIds as string[])
            : undefined,
        },
      );

      try {
        await this.draftRepository.delete(id, authorId);
      } catch (delErr) {
        const msg = delErr instanceof Error ? delErr.message : String(delErr);
        this.logger.warn(
          `Failed to delete draft ${id} after publishing: ${msg}`,
        );
      }

      const publishedWorkItem = result?.workItem;

      this.eventEmitter?.emit('draft.published', {
        draftId: id,
        workItemId: publishedWorkItem?.id,
        projectId: targetProjectId,
        authorId,
      });

      return result;
    } finally {
      this.publishingDraftIds.delete(id);
    }
  }

  async duplicateDraft(id: string, authorId: string) {
    const draft = await this.getDraft(id, authorId);

    const title = draft.title ? `${draft.title} (Copy)` : 'Untitled (Copy)';

    const duplicated = await this.draftRepository.create(
      {
        title,
        content: draft.content || draft.description || '',
        description: draft.description || draft.content || '',
        columnId: draft.columnId || undefined,
        priority: draft.priority,
        startDate: draft.startDate ? draft.startDate.toISOString() : undefined,
        dueDate: draft.dueDate ? draft.dueDate.toISOString() : undefined,
        labels: draft.labels,
        assigneeId: draft.assigneeId || undefined,
        assigneeIds: Array.isArray(draft.assigneeIds)
          ? (draft.assigneeIds as string[])
          : undefined,
        metadata: (draft.metadata as Record<string, unknown>) || undefined,
        spaceId: draft.spaceId || undefined,
      },
      authorId,
    );

    this.eventEmitter?.emit('draft.created', {
      draftId: duplicated.id,
      authorId,
      projectId: duplicated.projectId,
    });

    return duplicated;
  }

  async deleteDraft(id: string, authorId: string) {
    await this.getDraft(id, authorId);
    await this.draftRepository.delete(id, authorId);
    return { success: true, id };
  }
}

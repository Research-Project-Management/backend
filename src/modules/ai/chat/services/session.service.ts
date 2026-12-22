import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { getErrorMessage, RedisCacheService } from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { AI_ENGINE_PORT, AI_REDIS_KEYS } from '../../ai.constant';
import { SpaceAccessService } from '../../access/services/space.service';
import type { ResolvedSpaceScope } from '../../access/types/access.type';
import type { IAiEnginePort } from '../../engine/engine.port';
import { ChatRepository } from '../chat.repository';
import {
  formatChatMessage,
  formatChatSession,
  sanitizeMessageContent,
  sanitizeMessageRole,
  sanitizePersistedAttachments,
} from '../mappers/session.mapper';
import { sanitizeChatTitle } from '../domain/title.domain';
import type {
  AppendMessagesDto,
  CreateSessionDto,
  InternalAppendMessagesInput,
  InternalSessionMessageInput,
  RenameSessionDto,
  SessionMessageInputDto,
} from '../dto/session.dto';
import type {
  FormattedChatMessage,
  FormattedChatSession,
} from '../types/chat.type';

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly chatRepo: ChatRepository,
    private readonly spaceAccess: SpaceAccessService,
    @Optional() private readonly cache?: RedisCacheService,
    @Optional()
    @Inject(AI_ENGINE_PORT)
    private readonly engine?: IAiEnginePort,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  private async releaseEphemeralFilesForChats(
    chatIds: string[],
  ): Promise<void> {
    if (!chatIds.length) return;
    const nodeIds = await this.chatRepo
      .releaseEphemeralChatFileNodes(chatIds)
      .catch(() => []);
    if (!nodeIds.length || !this.filesPort?.detachBlobRef) return;
    await Promise.all(
      nodeIds.map((nodeId) =>
        this.filesPort!.detachBlobRef('ai_file_node', nodeId).catch(
          () => false,
        ),
      ),
    );
  }

  async invalidateCache(
    userId: string,
    chatId?: string,
    spaceId?: string | null,
  ): Promise<void> {
    if (!this.cache) return;
    let resolvedSpaceId: string | undefined;
    try {
      const resolved = await this.spaceAccess.resolveSpace(userId, spaceId);
      resolvedSpaceId = resolved.spaceId;
    } catch (_err) {
      // Fall back to direct spaceId/userId keys if space resolution fails during cache cleanup
      resolvedSpaceId = spaceId || userId;
    }

    const keySet = new Set<string>([
      AI_REDIS_KEYS.userChats(userId, resolvedSpaceId),
      AI_REDIS_KEYS.userChats(userId, userId),
      AI_REDIS_KEYS.userChats(userId, null),
    ]);
    if (spaceId) {
      keySet.add(AI_REDIS_KEYS.userChats(userId, spaceId));
    }
    if (chatId) {
      keySet.add(`${AI_REDIS_KEYS.chatSession(chatId)}:${userId}`);
    }

    await Promise.all(
      Array.from(keySet).map((key) => this.cache!.del(key)),
    ).catch((err: unknown) => {
      this.logger.warn(
        `Failed to invalidate AI session cache: ${getErrorMessage(err)}`,
      );
    });
  }

  async syncRewoundThread(
    userId: string,
    chatId: string,
    spaceId: string,
    keptMessageCount?: number,
  ): Promise<void> {
    if (
      typeof keptMessageCount === 'number' &&
      Number.isFinite(keptMessageCount) &&
      keptMessageCount >= 0
    ) {
      await this.chatRepo
        .truncateMessagesAfterCount(chatId, keptMessageCount)
        .catch((err: unknown) => {
          this.logger.warn(
            `Failed to truncate rewound AI messages for ${chatId}: ${getErrorMessage(err)}`,
          );
        });
    }
    await this.invalidateCache(userId, chatId, spaceId);
  }

  async getChats(
    userId: string,
    rawSpaceId?: string | null,
    allScopes = false,
  ): Promise<FormattedChatSession[]> {
    if (allScopes) {
      const cacheKey = AI_REDIS_KEYS.userChatsAll(userId);
      if (this.cache) {
        const cached = await this.cache.get<FormattedChatSession[]>(cacheKey);
        if (cached) return cached;
      }

      const rows = await this.chatRepo.findAllUserChats(userId);
      const result = rows.map(formatChatSession);
      if (this.cache) await this.cache.set(cacheKey, result, 1800);
      return result;
    }

    const scope = await this.spaceAccess.resolveSpace(userId, rawSpaceId);
    const cacheKey = AI_REDIS_KEYS.userChats(userId, scope.spaceId);

    if (this.cache) {
      const cached = await this.cache.get<FormattedChatSession[]>(cacheKey);
      if (cached) return cached;
    }

    const rows = await this.chatRepo.findUserChats(userId, scope.spaceId);
    const result = rows.map(formatChatSession);

    if (this.cache) {
      await this.cache.set(cacheKey, result, 1800);
    }
    return result;
  }

  /** Membership can be revoked after a chat was created/cached: re-check on every read. */
  private async assertCurrentSpaceAccess(
    userId: string,
    spaceId: string,
  ): Promise<void> {
    const allowed = await this.spaceAccess.hasSpaceOrProjectAccess(
      userId,
      spaceId,
    );
    if (!allowed) {
      throw new NotFoundException('Chat not found');
    }
  }

  async getChat(chatId: string, userId: string): Promise<FormattedChatSession> {
    const cacheKey = `${AI_REDIS_KEYS.chatSession(chatId)}:${userId}`;
    if (this.cache) {
      const cached = await this.cache.get<FormattedChatSession>(cacheKey);
      if (cached) {
        await this.assertCurrentSpaceAccess(userId, cached.spaceId);
        return cached;
      }
    }

    const row = await this.chatRepo.findChatByIdAndUser(chatId, userId);
    if (!row) {
      throw new NotFoundException('Chat not found');
    }
    await this.assertCurrentSpaceAccess(userId, row.spaceId);

    const formatted = formatChatSession(row);
    if (this.cache) {
      await this.cache.set(cacheKey, formatted, 1800);
    }
    return formatted;
  }

  async getChatMessages(
    chatId: string,
    userId: string,
    options?: { limit?: number; skip?: number },
  ): Promise<{ messages: FormattedChatMessage[]; total: number }> {
    const chatSpaceId = await this.chatRepo.findChatSpaceForUser(
      chatId,
      userId,
    );
    if (!chatSpaceId) {
      throw new NotFoundException('Chat not found');
    }
    await this.assertCurrentSpaceAccess(userId, chatSpaceId);

    const rawSkip = Number(options?.skip);
    const skip = Number.isFinite(rawSkip)
      ? Math.max(0, Math.trunc(rawSkip))
      : 0;
    const rawLimit = Number(options?.limit);
    const take =
      Number.isFinite(rawLimit) && rawLimit !== 0
        ? Math.min(200, Math.max(1, Math.trunc(rawLimit)))
        : 50;

    const { messages, total } = await this.chatRepo.findChatMessagesPage(
      chatId,
      skip,
      take,
    );
    return {
      messages: messages.map(formatChatMessage),
      total,
    };
  }

  async createChat(
    userId: string,
    dto: CreateSessionDto,
  ): Promise<FormattedChatSession> {
    let scope: ResolvedSpaceScope;
    let canonicalPageId = dto.pageId;

    if (dto.pageId) {
      const pageMeta = await this.spaceAccess.resolvePageScope(
        userId,
        dto.pageId,
        dto.spaceId,
      );
      canonicalPageId = pageMeta.canonicalPageId;
      scope = {
        spaceId: pageMeta.spaceId,
        projectId: pageMeta.projectId,
      };
    } else {
      scope = await this.spaceAccess.resolveSpace(userId, dto.spaceId);
    }

    const documentIds = dto.documentIds?.length
      ? await this.chatRepo.filterDocumentIdsToScope(dto.documentIds, {
          spaceId: scope.spaceId,
          userId,
          isPersonalScope: scope.projectId === null,
        })
      : undefined;

    const created = await this.chatRepo.createChat({
      createdById: userId,
      spaceId: scope.spaceId,
      pageId: canonicalPageId,
      title: sanitizeChatTitle(dto.title),
      documentIds,
    });

    if (dto.messages && dto.messages.length > 0) {
      const normalized = this.normalizeClientMessages(dto.messages);
      const updated = await this.chatRepo.createMessages(
        created.id,
        normalized,
        documentIds,
      );
      if (!updated) {
        throw new NotFoundException('Chat not found');
      }
      await this.invalidateCache(userId, created.id, scope.spaceId);
      return formatChatSession(updated);
    }

    await this.invalidateCache(userId, created.id, scope.spaceId);
    return formatChatSession(created);
  }

  async getPageChat(pageId: string, userId: string) {
    if (!pageId) {
      throw new BadRequestException('pageId is required');
    }
    const pageMeta = await this.spaceAccess.resolvePageScope(userId, pageId);
    const row = await this.chatRepo.findPageChat(
      pageMeta.canonicalPageId,
      userId,
    );
    const formatted = row ? formatChatSession(row) : null;
    return {
      chat: formatted,
      messages: formatted?.messages || [],
    };
  }

  async clearPageChat(pageId: string, userId: string) {
    if (!pageId) {
      throw new BadRequestException('pageId is required');
    }
    const pageMeta = await this.spaceAccess.resolvePageScope(userId, pageId);
    const result = await this.chatRepo.deletePageChat(
      pageMeta.canonicalPageId,
      userId,
    );

    if (result.chatIds.length > 0) {
      await this.releaseEphemeralFilesForChats(result.chatIds);
      const engine = this.engine;
      await Promise.all([
        ...(engine
          ? result.chatIds.map((id) =>
              engine.deleteThread(pageMeta.spaceId, id).catch(() => undefined),
            )
          : []),
        ...result.chatIds.map((id) =>
          this.invalidateCache(userId, id, pageMeta.spaceId),
        ),
      ]);
    } else {
      await this.invalidateCache(userId, undefined, pageMeta.spaceId);
    }
    return { success: true };
  }

  async appendMessages(
    chatId: string,
    userId: string,
    dto: AppendMessagesDto,
  ): Promise<FormattedChatSession> {
    const chat = await this.chatRepo.findChatByIdAndUser(chatId, userId);
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }
    if (!dto.messages || dto.messages.length === 0) {
      throw new UnprocessableEntityException('Messages array cannot be empty');
    }

    const formatted = this.normalizeClientMessages(dto.messages);

    if (formatted.some((m) => !m.content || !m.content.trim())) {
      throw new UnprocessableEntityException('Message content cannot be empty');
    }

    const scopedDocumentIds = dto.documentIds?.length
      ? await this.chatRepo.filterDocumentIdsToScope(dto.documentIds, {
          spaceId: chat.spaceId,
          userId,
          isPersonalScope: chat.space?.projectId == null,
        })
      : undefined;

    const updated = await this.chatRepo.createMessages(
      chatId,
      formatted,
      scopedDocumentIds,
    );
    if (!updated) {
      throw new NotFoundException('Chat not found');
    }

    await this.invalidateCache(chat.createdById, chatId, chat.spaceId);
    return formatChatSession(updated);
  }

  /**
   * Lightweight message append for internal `ChatService` turns whose chat
   * ownership was already verified by `authorizeChatTurn` and whose caller
   * does not need the full chat history reloaded.
   */
  async appendMessagesFast(
    chatId: string,
    userId: string,
    spaceId: string,
    dto: InternalAppendMessagesInput,
  ): Promise<void> {
    if (!dto.messages || dto.messages.length === 0) {
      return;
    }

    const formatted = this.normalizeInternalMessages(dto.messages);

    if (formatted.some((m) => !m.content || !m.content.trim())) {
      return;
    }

    await this.chatRepo.insertMessagesFast(chatId, formatted, dto.documentIds);
    await this.invalidateCache(userId, chatId, spaceId);
  }

  private normalizeClientMessages(messages: SessionMessageInputDto[]) {
    for (const m of messages) {
      if ((m.role as string) !== 'user') {
        throw new BadRequestException(
          'Only user messages can be appended by client',
        );
      }
    }
    return messages.map((m) => ({
      role: 'user' as const,
      content: sanitizeMessageContent(m.content),
      sources: sanitizePersistedAttachments(m.attachments) as
        Prisma.InputJsonValue | undefined,
      widgets: undefined,
      selectionContext: m.selectionContext as Prisma.InputJsonValue | undefined,
    }));
  }

  private normalizeInternalMessages(messages: InternalSessionMessageInput[]) {
    return messages.map((m) => ({
      role: sanitizeMessageRole(m.role),
      content: sanitizeMessageContent(m.content),
      sources: sanitizePersistedAttachments(m.attachments || m.sources) as
        Prisma.InputJsonValue | undefined,
      widgets: m.widgets as Prisma.InputJsonValue | undefined,
      response: m.response as Prisma.InputJsonValue | undefined,
      selectionContext: m.selectionContext as Prisma.InputJsonValue | undefined,
    }));
  }

  async renameChat(
    chatId: string,
    userId: string,
    dto: RenameSessionDto,
  ): Promise<FormattedChatSession> {
    const chat = await this.chatRepo.findChatByIdAndUser(chatId, userId);
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    const updated = await this.chatRepo.updateChatTitle(
      chatId,
      sanitizeChatTitle(dto.title),
    );
    await this.invalidateCache(chat.createdById, chatId, chat.spaceId);
    return formatChatSession(updated);
  }

  async deleteChat(chatId: string, userId: string) {
    const chat = await this.chatRepo.findChatByIdAndUser(chatId, userId);
    if (!chat) {
      throw new NotFoundException('Chat not found');
    }

    await this.chatRepo.deleteChat(chatId);
    await this.releaseEphemeralFilesForChats([chatId]);
    await this.engine
      ?.deleteThread(chat.spaceId, chatId)
      .catch(() => undefined);
    await this.invalidateCache(chat.createdById, chatId, chat.spaceId);
    return { success: true };
  }

  async clearMemory(userId: string, spaceId?: string) {
    const rawTarget =
      spaceId && spaceId !== 'clear' && spaceId !== userId ? spaceId : null;
    const scope = await this.spaceAccess.resolveSpace(userId, rawTarget);
    const deleted = await this.chatRepo.clearUserChats(userId, scope.spaceId);
    if (deleted.chatIds.length > 0) {
      await this.releaseEphemeralFilesForChats(deleted.chatIds);
    }

    const engine = this.engine;
    if (scope.projectId === null && engine) {
      await engine.deleteSpaceThreads(scope.spaceId).catch(() => undefined);
    } else if (engine && deleted.chatIds.length > 0) {
      await Promise.all(
        deleted.chatIds.map((id) =>
          engine.deleteThread(scope.spaceId, id).catch(() => undefined),
        ),
      );
    }

    await this.invalidateCache(userId, undefined, scope.spaceId);
    return { success: true };
  }
}

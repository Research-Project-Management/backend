import {
  Inject,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { getErrorMessage } from '@/core';
import { AI_ENGINE_PORT } from '../../ai.constant';
import { AccessService } from '../../access/services/access.service';
import type { ChatOwnershipRecord } from '../../access/types/access.type';
import type { IAiEnginePort } from '../../engine/engine.port';
import { encodeSseEvent } from '../../engine/domain/stream.mapper';
import type {
  EngineChatRequest,
  EngineChatResponse,
  StreamCompletionResult,
} from '../../engine/types/engine.type';
import {
  buildEngineChatRequest,
  extractNormalizedMessages,
  sanitizeClientContext,
  sanitizeLlmOverride,
} from '../domain/context.mapper';
import { deriveInitialChatTitle } from '../domain/title.domain';
import type { QueryDto, ResumeDto } from '../dto/query.dto';
import type { ExecuteChatResult } from '../types/chat.type';
import { SessionService } from './session.service';
import { TitleService } from './title.service';

export interface ChatTurnOptions {
  prependSystemMessage?: string;
  initialTitleHint?: string;
}

interface PreparedChatTurn {
  chatId: string;
  title: string;
  spaceId: string;
  ephemeral: boolean;
  userQuery: string;
  resolvedDocumentIds: string[];
  persistUserMsgPromise: Promise<unknown>;
  engineRequest: EngineChatRequest;
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
    private readonly accessService: AccessService,
    private readonly sessionService: SessionService,
    private readonly titleService: TitleService,
  ) {}

  async stream(
    userId: string,
    dto: QueryDto,
    reply: FastifyReply,
    delegationToken?: string,
    options?: ChatTurnOptions,
  ): Promise<void> {
    const turn = await this.prepareChatTurn(
      userId,
      dto,
      delegationToken,
      options,
    );
    const initialFrames = turn.ephemeral
      ? []
      : [
          encodeSseEvent({
            type: 'meta',
            chatId: turn.chatId,
            title: turn.title,
          }),
        ];

    const onComplete = async (result: StreamCompletionResult) => {
      if (turn.ephemeral) return;
      await turn.persistUserMsgPromise;
      const hasWidgets = Boolean(result.widgets && result.widgets.length > 0);
      if (result.cancelled || (!result.content.trim() && !hasWidgets)) return;

      await this.persistAssistantResponse({
        chatId: turn.chatId,
        userId,
        spaceId: turn.spaceId,
        userText: turn.userQuery,
        assistantText: this.resolveFallbackAssistantText(
          result.content,
          result.widgets,
        ),
        sources: result.sources,
        widgets: result.widgets,
        currentTitle: turn.title,
        documentIds: turn.resolvedDocumentIds,
      });
    };

    return this.engine.chatStream(turn.engineRequest, reply, {
      initialFrames,
      onComplete,
    });
  }

  async execute(
    userId: string,
    dto: QueryDto,
    delegationToken?: string,
    options?: ChatTurnOptions,
  ): Promise<ExecuteChatResult> {
    const turn = await this.prepareChatTurn(
      userId,
      dto,
      delegationToken,
      options,
    );
    await turn.persistUserMsgPromise;

    const response = await this.engine.chatSync(turn.engineRequest);

    if (
      !turn.ephemeral &&
      (response.content.trim() ||
        (response.widgets && response.widgets.length > 0))
    ) {
      await this.persistAssistantResponse({
        chatId: turn.chatId,
        userId,
        spaceId: turn.spaceId,
        userText: turn.userQuery,
        assistantText: this.resolveFallbackAssistantText(
          response.content,
          response.widgets,
        ),
        sources: response.sources,
        widgets: response.widgets,
        currentTitle: turn.title,
        documentIds: turn.resolvedDocumentIds,
      });
    }

    return {
      role: 'assistant',
      content: response.content,
      route: response.route,
      status: response.status,
      sources: response.sources,
      citations: response.citations,
      ...(response.widgets && response.widgets.length > 0
        ? { widgets: response.widgets }
        : {}),
      interrupts: response.interrupts,
      usage: response.usage,
      chatId: turn.chatId,
      title: turn.title,
      trace_id: response.trace_id,
    };
  }

  async resumeStream(
    userId: string,
    dto: ResumeDto,
    reply: FastifyReply,
    delegationToken?: string,
  ): Promise<void> {
    const engineRequest = await this.prepareResumeTurn(
      userId,
      dto,
      delegationToken,
    );

    return this.engine.resumeStream(engineRequest, reply, {
      onComplete: async (result) => {
        if (result.cancelled) return;
        await this.persistResumedAssistantMessage({
          chatId: dto.chatId,
          userId,
          spaceId: engineRequest.space_id,
          content: result.content,
          sources: result.sources,
          widgets: result.widgets,
          mode: 'stream',
        });
      },
    });
  }

  async resumeSync(
    userId: string,
    dto: ResumeDto,
    delegationToken?: string,
  ): Promise<EngineChatResponse> {
    const engineRequest = await this.prepareResumeTurn(
      userId,
      dto,
      delegationToken,
    );

    const response = await this.engine.resumeSync(engineRequest);

    await this.persistResumedAssistantMessage({
      chatId: dto.chatId,
      userId,
      spaceId: engineRequest.space_id,
      content: response.content,
      sources: response.sources,
      widgets: response.widgets,
      mode: 'sync',
    });
    return response;
  }

  async cancel(userId: string, chatId: string, rawSpaceId?: string) {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    await this.engine.cancelThread(scope.spaceId, chatId);
    return { chatId, spaceId: scope.spaceId, status: 'cancelling' as const };
  }

  async revertTurn(
    userId: string,
    traceId: string,
    rawSpaceId?: string,
    authorization?: string,
    entityIds?: string[],
  ) {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    return this.engine.revertTurn(
      traceId,
      scope.spaceId,
      authorization,
      entityIds,
    );
  }

  async listCheckpoints(
    userId: string,
    chatId: string,
    rawSpaceId?: string,
    limit?: number,
  ) {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    return this.engine.listThreadCheckpoints(chatId, scope.spaceId, limit);
  }

  async rewindThread(
    userId: string,
    chatId: string,
    checkpointId: string,
    rawSpaceId?: string,
    authorization?: string,
    revertTraceIds?: string[],
  ) {
    const cleanCheckpoint = (checkpointId || '').trim();
    if (!cleanCheckpoint) {
      throw new UnprocessableEntityException('checkpointId is required');
    }
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    const rewound = await this.engine.rewindThread(
      chatId,
      scope.spaceId,
      cleanCheckpoint,
      authorization,
      revertTraceIds,
    );
    await this.sessionService.syncRewoundThread(
      userId,
      chatId,
      scope.spaceId,
      rewound.message_count,
    );
    return rewound;
  }

  private async prepareChatTurn(
    userId: string,
    dto: QueryDto,
    delegationToken?: string,
    options?: ChatTurnOptions,
  ): Promise<PreparedChatTurn> {
    const normalized = extractNormalizedMessages(dto);
    const userMsgs = normalized.filter((m) => m.role === 'user');
    const lastUserMsg = userMsgs[userMsgs.length - 1];
    if (!lastUserMsg || !lastUserMsg.content.trim()) {
      throw new UnprocessableEntityException('Message content cannot be empty');
    }

    const isEphemeral = dto.ephemeral === true;
    const turnAccess = await this.accessService.authorizeChatTurn({
      userId,
      spaceId: dto.spaceId,
      chatId: isEphemeral ? undefined : dto.chatId,
      pageId: dto.pageId,
      documentIds: dto.documentIds ?? [],
      attachedSources: dto.context?.attached_sources,
    });
    const enrichedSources = turnAccess.enrichedSources;

    const scopedDocSet = new Set<string>(turnAccess.resolvedDocumentIds);
    for (const source of enrichedSources) {
      if (source.source_id) {
        scopedDocSet.add(source.source_id);
      }
    }
    const scopedDocumentIds = Array.from(scopedDocSet);

    const effectiveDto: QueryDto =
      enrichedSources.length > 0
        ? {
            ...dto,
            context: {
              ...(dto.context && typeof dto.context === 'object'
                ? dto.context
                : {}),
              attached_sources: enrichedSources,
            },
          }
        : dto;

    let chatId = '';
    let title = '';
    let persistUserMsgPromise: Promise<unknown> = Promise.resolve();

    if (!isEphemeral) {
      const established = await this.resolveOrEstablishChat({
        userId,
        spaceId: dto.spaceId || turnAccess.spaceId,
        canonicalPageId: turnAccess.canonicalPageId,
        rawPageId: dto.pageId,
        existingChat: turnAccess.existingChat,
        userQuery: lastUserMsg.content,
        documentIds: scopedDocumentIds,
        initialTitleHint: options?.initialTitleHint,
      });
      chatId = established.chatId;
      title = established.title;

      const userAttachments = lastUserMsg.attachments ?? lastUserMsg.sources;
      persistUserMsgPromise = this.sessionService
        .appendMessagesFast(chatId, userId, turnAccess.spaceId, {
          messages: [
            {
              role: 'user',
              content: lastUserMsg.content,
              ...(userAttachments !== undefined
                ? { sources: userAttachments }
                : {}),
            },
          ],
          documentIds: scopedDocumentIds,
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Could not persist user message: ${getErrorMessage(err)}`,
          );
        });
    }

    const engineRequest = buildEngineChatRequest({
      userId,
      spaceId: turnAccess.spaceId,
      projectId: turnAccess.projectId,
      chatId: isEphemeral ? null : chatId,
      pageId: turnAccess.canonicalPageId ?? dto.pageId,
      documentIds: scopedDocumentIds,
      dto: effectiveDto,
      prependSystemMessage: options?.prependSystemMessage,
      delegationToken,
      llmOverride: turnAccess.llmOverride,
      userProfile: turnAccess.userProfile,
    });

    return {
      chatId,
      title,
      spaceId: turnAccess.spaceId,
      ephemeral: isEphemeral,
      userQuery: lastUserMsg.content,
      resolvedDocumentIds: scopedDocumentIds,
      persistUserMsgPromise,
      engineRequest,
    };
  }

  private async prepareResumeTurn(
    userId: string,
    dto: ResumeDto,
    delegationToken?: string,
  ) {
    const turnAccess = await this.accessService.authorizeChatTurn({
      userId,
      spaceId: dto.spaceId,
      chatId: dto.chatId,
      pageId: dto.pageId,
      documentIds: dto.documentIds,
    });

    const sanitizedCtx = sanitizeClientContext(dto.context);
    const rawModelId =
      typeof dto.modelId === 'string' && dto.modelId.trim()
        ? dto.modelId.trim()
        : typeof sanitizedCtx.model_id === 'string' &&
            sanitizedCtx.model_id.trim()
          ? sanitizedCtx.model_id.trim()
          : typeof sanitizedCtx.modelId === 'string' &&
              sanitizedCtx.modelId.trim()
            ? sanitizedCtx.modelId.trim()
            : '';
    delete sanitizedCtx.modelId;

    const resumeContext: Record<string, unknown> = {
      ...sanitizedCtx,
      user_id: userId,
    };
    if (rawModelId && rawModelId !== 'auto') {
      resumeContext.model_id = rawModelId;
    } else {
      delete resumeContext.model_id;
    }
    if (turnAccess.projectId) {
      resumeContext.project_id = turnAccess.projectId;
    }
    const safeLlmOverride = sanitizeLlmOverride(turnAccess.llmOverride);
    if (safeLlmOverride) {
      resumeContext.llm_override = safeLlmOverride;
    }
    if (turnAccess.userProfile) {
      resumeContext.user_profile = turnAccess.userProfile;
    }

    return {
      decision: dto.decision,
      space_id: turnAccess.spaceId,
      chat_id: dto.chatId,
      page_id: turnAccess.canonicalPageId ?? dto.pageId ?? null,
      document_ids: turnAccess.resolvedDocumentIds,
      context: resumeContext,
      ...(delegationToken ? { delegation_token: delegationToken } : {}),
    };
  }

  private async persistResumedAssistantMessage(params: {
    chatId: string;
    userId: string;
    spaceId: string;
    content: string;
    sources: unknown[];
    widgets?: unknown[];
    mode: 'stream' | 'sync';
  }): Promise<void> {
    const hasWidgets = Boolean(params.widgets && params.widgets.length > 0);
    if (!params.content.trim() && !hasWidgets) return;

    await this.sessionService
      .appendMessagesFast(params.chatId, params.userId, params.spaceId, {
        messages: [
          {
            role: 'assistant',
            content: this.resolveFallbackAssistantText(
              params.content,
              params.widgets,
            ),
            ...(params.sources.length > 0 ? { sources: params.sources } : {}),
            ...(hasWidgets ? { widgets: params.widgets } : {}),
          },
        ],
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Could not persist resumed ${params.mode} assistant message: ${getErrorMessage(err)}`,
        );
      });
  }

  private async persistAssistantResponse(params: {
    chatId: string;
    userId: string;
    spaceId: string;
    userText: string;
    assistantText: string;
    sources: unknown[];
    widgets?: unknown[];
    currentTitle: string;
    documentIds: string[];
  }): Promise<void> {
    try {
      await this.sessionService.appendMessagesFast(
        params.chatId,
        params.userId,
        params.spaceId,
        {
          messages: [
            {
              role: 'assistant',
              content: params.assistantText,
              ...(params.sources.length > 0 ? { sources: params.sources } : {}),
              ...(params.widgets && params.widgets.length > 0
                ? { widgets: params.widgets }
                : {}),
            },
          ],
          documentIds: params.documentIds,
        },
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Could not persist assistant message: ${getErrorMessage(err)}`,
      );
    }

    void this.titleService.maybeGenerateTitle({
      chatId: params.chatId,
      userId: params.userId,
      spaceId: params.spaceId,
      userText: params.userText,
      assistantText: params.assistantText,
      currentTitle: params.currentTitle,
      documentIds: params.documentIds,
    });
  }

  private resolveFallbackAssistantText(
    content: string,
    widgets?: unknown[],
  ): string {
    if (content.trim()) return content;
    const hasEditorPatches = Boolean(
      widgets?.some(
        (w) =>
          w &&
          typeof w === 'object' &&
          (w as Record<string, unknown>).type === 'editor_patches',
      ),
    );
    return hasEditorPatches
      ? 'Proposed manuscript edits ready for review.'
      : 'Workspace summary ready.';
  }

  private async resolveOrEstablishChat(params: {
    userId: string;
    spaceId?: string;
    canonicalPageId?: string;
    rawPageId?: string;
    existingChat: ChatOwnershipRecord | null;
    userQuery: string;
    documentIds: string[];
    initialTitleHint?: string;
  }): Promise<{ chatId: string; title: string }> {
    if (params.existingChat) {
      return {
        chatId: params.existingChat.id,
        title: params.existingChat.title,
      };
    }

    const hint = params.initialTitleHint?.trim();
    const initialTitle =
      hint || deriveInitialChatTitle(params.userQuery, params.documentIds);
    const created = await this.sessionService.createChat(params.userId, {
      spaceId: params.spaceId,
      pageId: params.canonicalPageId || params.rawPageId,
      title: initialTitle,
      documentIds: params.documentIds,
    });
    return { chatId: created.id, title: created.title };
  }
}

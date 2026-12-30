import {
  ConflictException,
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
  EngineResumeRequest,
  AIResponse,
  StreamCompletionResult,
} from '../../engine/types/engine.type';
import {
  buildEngineChatRequest,
  buildEngineResumeRequest,
  extractNormalizedMessages,
} from '../domain/context.mapper';
import { deriveInitialChatTitle } from '../domain/title.domain';
import type { QueryDto, ResumeDto } from '../dto/query.dto';
import type { ExecuteChatResult, ResumeChatResult } from '../types/chat.type';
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
  spaceType: 'personal' | 'project';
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
      if (!result.content.trim() && !hasWidgets) return;

      await this.persistAssistantResponse({
        chatId: turn.chatId,
        userId,
        spaceId: turn.spaceId,
        spaceType: turn.spaceType,
        userText: turn.userQuery,
        assistantText: this.resolveFallbackAssistantText(
          result.content,
          result.widgets,
        ),
        sources: result.sources,
        response: result.response,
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

    const responseText = this.extractResponseText(response.response);
    if (!turn.ephemeral && (responseText.trim() || response.widgets?.length)) {
      await this.persistAssistantResponse({
        chatId: turn.chatId,
        userId,
        spaceId: turn.spaceId,
        spaceType: turn.spaceType,
        userText: turn.userQuery,
        assistantText: this.resolveFallbackAssistantText(
          responseText,
          response.widgets,
        ),
        sources: response.sources,
        response: response.response,
        widgets: response.widgets,
        currentTitle: turn.title,
        documentIds: turn.resolvedDocumentIds,
      });
    }

    return {
      role: 'assistant',
      response: response.response,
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
        const hasWidgets = Boolean(result.widgets && result.widgets.length > 0);
        if (!result.content.trim() && !hasWidgets) return;
        await this.persistResumedAssistantMessage({
          chatId: dto.chatId,
          userId,
          spaceId: engineRequest.space_id,
          spaceType: engineRequest.space_type,
          content: result.content,
          sources: result.sources,
          response: result.response,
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
  ): Promise<ResumeChatResult> {
    const engineRequest = await this.prepareResumeTurn(
      userId,
      dto,
      delegationToken,
    );

    const response = await this.engine.resumeSync(engineRequest);
    if (!response.response) {
      throw new UnprocessableEntityException(
        'AI response envelope is missing from resume result.',
      );
    }

    const responseText = this.extractResponseText(response.response);
    await this.persistResumedAssistantMessage({
      chatId: dto.chatId,
      userId,
      spaceId: engineRequest.space_id,
      spaceType: engineRequest.space_type,
      content: responseText,
      sources: response.sources,
      response: response.response,
      widgets: response.widgets,
      mode: 'sync',
    });
    return {
      response: response.response,
      trace_id: response.trace_id,
    };
  }

  private async assertThreadNotBusy(
    spaceId: string,
    chatId: string,
  ): Promise<void> {
    let state: { status?: string } | null = null;
    try {
      state = await this.engine.getThreadState(spaceId, chatId);
    } catch (_err) {
      // Fail-open when thread-state probe is unavailable; engine enforces lease on /chat.
      return;
    }
    if (state?.status === 'running') {
      throw new ConflictException({
        error: 'thread_busy',
        message: 'Another run is already in progress for this chat.',
      });
    }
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
      spaceType: dto.spaceType,
      chatId: isEphemeral ? undefined : dto.chatId,
      pageId: dto.pageId,
      documentIds: dto.documentIds ?? [],
      attachedSources: dto.context?.attached_sources,
    });
    const enrichedSources = turnAccess.enrichedSources;
    const scopedDocumentIds = this.mergeScopedDocumentIds(
      turnAccess.resolvedDocumentIds,
      enrichedSources,
    );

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

      if (turnAccess.existingChat) {
        await this.assertThreadNotBusy(turnAccess.spaceId, chatId);
      }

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
      spaceType: turnAccess.spaceType,
      chatId: isEphemeral ? null : chatId,
      pageId: turnAccess.canonicalPageId ?? dto.pageId,
      documentIds: scopedDocumentIds,
      enrichedSources,
      dto,
      prependSystemMessage: options?.prependSystemMessage,
      delegationToken,
      llmOverride: turnAccess.llmOverride,
      userProfile: turnAccess.userProfile,
    });

    return {
      chatId,
      title,
      spaceId: turnAccess.spaceId,
      spaceType: turnAccess.spaceType,
      ephemeral: isEphemeral,
      userQuery: lastUserMsg.content,
      resolvedDocumentIds: scopedDocumentIds,
      persistUserMsgPromise,
      engineRequest,
    };
  }

  async prepareDetachedStartRun(
    userId: string,
    chatId: string,
    dto: QueryDto,
    delegationToken?: string,
  ): Promise<EngineChatRequest> {
    const turnAccess = await this.accessService.authorizeChatTurn({
      userId,
      spaceId: dto.spaceId,
      spaceType: dto.spaceType,
      chatId,
      pageId: dto.pageId,
      documentIds: dto.documentIds ?? [],
      attachedSources: dto.context?.attached_sources,
    });
    const scopedDocumentIds = this.mergeScopedDocumentIds(
      turnAccess.resolvedDocumentIds,
      turnAccess.enrichedSources,
    );
    return buildEngineChatRequest({
      userId,
      spaceId: turnAccess.spaceId,
      spaceType: turnAccess.spaceType,
      chatId,
      pageId: turnAccess.canonicalPageId ?? dto.pageId,
      documentIds: scopedDocumentIds,
      enrichedSources: turnAccess.enrichedSources,
      dto,
      delegationToken,
      llmOverride: turnAccess.llmOverride,
      userProfile: turnAccess.userProfile,
    });
  }

  private mergeScopedDocumentIds(
    resolvedDocumentIds: string[],
    enrichedSources: Array<{ source_id?: string | null }>,
  ): string[] {
    const scopedDocSet = new Set<string>(resolvedDocumentIds);
    for (const source of enrichedSources) {
      if (source.source_id) {
        scopedDocSet.add(source.source_id);
      }
    }
    return Array.from(scopedDocSet);
  }

  async prepareResumeTurn(
    userId: string,
    dto: ResumeDto,
    delegationToken?: string,
  ): Promise<EngineResumeRequest> {
    const turnAccess = await this.accessService.authorizeChatTurn({
      userId,
      spaceId: dto.spaceId,
      spaceType: dto.spaceType,
      chatId: dto.chatId,
      pageId: dto.pageId,
      documentIds: dto.documentIds,
    });

    return buildEngineResumeRequest({
      userId,
      spaceId: turnAccess.spaceId,
      spaceType: turnAccess.spaceType,
      chatId: dto.chatId,
      pageId: turnAccess.canonicalPageId ?? dto.pageId ?? null,
      documentIds: turnAccess.resolvedDocumentIds,
      dto,
      delegationToken,
      llmOverride: turnAccess.llmOverride,
      userProfile: turnAccess.userProfile,
    });
  }

  private async persistResumedAssistantMessage(params: {
    chatId: string;
    userId: string;
    spaceId: string;
    spaceType: 'personal' | 'project';
    content: string;
    sources: unknown[];
    response?: unknown;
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
            ...(params.response ? { response: params.response } : {}),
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
    spaceType: 'personal' | 'project';
    userText: string;
    assistantText: string;
    sources: unknown[];
    response?: unknown;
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
              ...(params.response ? { response: params.response } : {}),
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
      spaceType: params.spaceType,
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
      ? 'Proposed page edits ready for review.'
      : 'Space summary ready.';
  }

  private extractResponseText(response?: AIResponse): string {
    if (!response) return '';
    const blocks = Array.isArray(response.blocks)
      ? response.blocks
          .map((block) => {
            if (!block || typeof block !== 'object') return '';
            const value = (block as Record<string, unknown>).content;
            return typeof value === 'string' ? value : '';
          })
          .filter(Boolean)
      : [];
    return (
      blocks.join('\n\n') ||
      (typeof response.summary === 'string' ? response.summary : '')
    );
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

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { fromPartial } from '@total-typescript/shoehorn';
import type { FastifyReply } from 'fastify';
import type { PrismaService, RedisCacheService } from '@/core';
import type { AiFacade } from '@/modules/ai/ai.facade';
import type { DocumentAccessService } from '@/modules/ai/access/services/document.service';
import {
  buildEngineChatRequest,
  isSafeByokBaseUrl,
  normalizeIntentHint,
} from '@/modules/ai/chat/domain/context.mapper';
import { ChatController } from '@/modules/ai/chat/controllers/chat.controller';
import { SessionController } from '@/modules/ai/chat/controllers/session.controller';
import { WorkspaceController } from '@/modules/ai/chat/controllers/workspace.controller';
import { isGenericChatTitle } from '@/modules/ai/chat/domain/title.domain';
import { AppendMessagesDto } from '@/modules/ai/chat/dto/session.dto';
import type { ChatService } from '@/modules/ai/chat/services/chat.service';
import { PaperChatService } from '@/modules/ai/chat/services/paper.service';
import type { SessionService } from '@/modules/ai/chat/services/session.service';
import type { ThreadService } from '@/modules/ai/chat/services/thread.service';
import type { IAiEnginePort } from '@/modules/ai/engine/engine.port';
import type { StreamCompletionResult } from '@/modules/ai/engine/types/engine.type';
import {
  mergeAndEncryptEditorConfig,
  resolveDecryptedLlmOverride,
  sanitizeEditorConfigForClient,
} from '@/modules/identity/user/utils/user.util';
import {
  createAiServiceHarness,
  makeChatRecord,
  mockChatId,
  mockPageId,
  mockPersonalSpaceId,
  mockProjectId,
  mockUserId,
} from './ai-test.harness';

describe('AI ChatService Stream & Document Access', () => {
  let chatService: ChatService;
  let threadService: ThreadService;
  let sessionService: SessionService;
  let documentAccess: DocumentAccessService;
  let aiFacade: AiFacade;
  let mockEngine: jest.Mocked<IAiEnginePort>;
  let mockPrisma: ReturnType<typeof createAiServiceHarness>['mockPrisma'];
  let mockReply: FastifyReply;

  beforeEach(() => {
    const h = createAiServiceHarness();
    chatService = h.chatService;
    threadService = h.threadService;
    sessionService = h.sessionService;
    documentAccess = h.documentAccess;
    aiFacade = h.aiFacade;
    mockEngine = h.mockEngine;
    mockPrisma = h.mockPrisma;
    mockReply = h.mockReply;
  });

  describe('stream & execute', () => {
    it('rejects empty query with 422 UnprocessableEntityException', async () => {
      await expect(
        chatService.stream(mockUserId, { query: '   ' }, mockReply),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejects unauthorized project access with 403 ForbiddenException', async () => {
      mockPrisma.project.findFirst.mockResolvedValue(null);

      await expect(
        chatService.stream(
          mockUserId,
          {
            spaceId: mockProjectId,
            spaceType: 'project',
            query: 'Check project docs',
          },
          mockReply,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects chat owned by another user with 403 ForbiddenException', async () => {
      mockPrisma.aiChat.findFirst.mockResolvedValue(
        makeChatRecord({ createdById: 'other-user-id' }),
      );

      await expect(
        chatService.stream(
          mockUserId,
          {
            chatId: mockChatId,
            spaceType: 'personal',
            query: 'Inspect secret chat',
          },
          mockReply,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('auto-creates session, streams via engine, and persists content and sources on completion', async () => {
      type OnCompleteFn = (
        result: StreamCompletionResult,
      ) => Promise<void> | void;
      let capturedOnComplete: OnCompleteFn | undefined;
      mockEngine.chatStream.mockImplementation(
        async (_req, _reply, options) => {
          capturedOnComplete = options?.onComplete;
        },
      );

      const query = 'Summarize FluxKV memory reduction';
      await chatService.stream(
        mockUserId,
        {
          query,
          spaceType: 'personal',
          webSearchSites: ['arxiv.org'],
          groundingRequired: true,
          evidenceScope: 'web',
        },
        mockReply,
      );

      const createArgs = mockPrisma.aiChat.create.mock.calls[0]?.[0];
      expect(createArgs?.data.createdById).toBe(mockUserId);
      expect(createArgs?.data.title).toBe('Summarize FluxKV memory reduction');

      const [streamReq, streamReply, streamOpts] =
        mockEngine.chatStream.mock.calls[0];
      expect(streamReq.chat_id).toBe(mockChatId);
      expect(streamReq.space_id).toBe(mockPersonalSpaceId);
      expect(streamReq.grounding_required).toBe(true);
      expect(streamReq.evidence_scope).toBe('web');
      expect(streamReq.context).toEqual(
        expect.objectContaining({ allowed_domains: ['arxiv.org'] }),
      );
      expect(streamReply).toBe(mockReply);
      expect(streamOpts?.initialFrames).toEqual([
        expect.stringContaining('"type":"meta"'),
      ]);

      expect(capturedOnComplete).toBeDefined();
      await capturedOnComplete!({
        content: 'FluxKV reduces VRAM by 63.8%.',
        route: 'rag_agent',
        citations: [{ source_id: 'fluxkv-2026', title: 'Report', page: 2 }],
        sources: [{ source: 'fluxkv-2026 (p.2)', title: 'Report', page: 2 }],
        interrupts: [],
        cancelled: false,
      });

      const msgCalls = mockPrisma.aiMessage.createMany.mock.calls;
      const lastMsgCall = msgCalls[msgCalls.length - 1]?.[0];
      expect(lastMsgCall?.data).toEqual([
        expect.objectContaining({
          chatId: mockChatId,
          role: 'assistant',
          content: 'FluxKV reduces VRAM by 63.8%.',
          sources: [{ source: 'fluxkv-2026 (p.2)', title: 'Report', page: 2 }],
        }),
      ]);
    });

    it('preserves existing chat title on follow-up turn without overwriting or re-generating title', async () => {
      mockPrisma.aiChat.findFirst.mockResolvedValue(
        makeChatRecord({ title: 'FluxKV Deep Dive' }),
      );

      type OnCompleteFn = (
        result: StreamCompletionResult,
      ) => Promise<void> | void;
      let capturedOnComplete: OnCompleteFn | undefined;
      mockEngine.chatStream.mockImplementation(
        async (_req, _reply, options) => {
          capturedOnComplete = options?.onComplete;
        },
      );

      await chatService.stream(
        mockUserId,
        {
          chatId: mockChatId,
          query: 'Follow-up question about eviction policy',
          spaceType: 'personal',
        },
        mockReply,
      );

      const [, , streamOpts] = mockEngine.chatStream.mock.calls[0];
      expect(streamOpts?.initialFrames).toEqual([
        `data: ${JSON.stringify({ type: 'meta', chatId: mockChatId, title: 'FluxKV Deep Dive' })}\n\n`,
      ]);

      await capturedOnComplete!({
        content: 'LRU eviction is bounded.',
        route: 'direct',
        citations: [],
        sources: [],
        interrupts: [],
        cancelled: false,
      });

      expect(mockEngine.chatSync).not.toHaveBeenCalled();
      expect(mockPrisma.aiChat.create).not.toHaveBeenCalled();
    });

    it('skips persisting cancelled stream responses while persisting user message in page-scoped chat', async () => {
      mockPrisma.page.findFirst.mockResolvedValue({
        id: mockPageId,
        title: 'Introduction',
        spaceId: mockPersonalSpaceId,
      });

      type OnCompleteFn = (
        result: StreamCompletionResult,
      ) => Promise<void> | void;
      let capturedOnComplete: OnCompleteFn | undefined;
      mockEngine.chatStream.mockImplementation(
        async (_req, _reply, options) => {
          capturedOnComplete = options?.onComplete;
        },
      );

      await chatService.stream(
        mockUserId,
        {
          pageId: mockPageId,
          spaceType: 'personal',
          query: 'Polish paragraph',
        },
        mockReply,
      );

      await capturedOnComplete!({
        content: 'Partial cancelled text',
        route: 'direct',
        citations: [],
        sources: [],
        interrupts: [],
        cancelled: true,
      });

      expect(mockPrisma.aiMessage.createMany).toHaveBeenCalledTimes(2);
      expect(
        mockPrisma.aiMessage.createMany.mock.calls[0]?.[0]?.data[0]?.role,
      ).toBe('user');
      expect(
        mockPrisma.aiMessage.createMany.mock.calls[1]?.[0]?.data[0]?.role,
      ).toBe('assistant');
      expect(
        mockPrisma.aiMessage.createMany.mock.calls[1]?.[0]?.data[0]?.content,
      ).toBe('Partial cancelled text');

      // Empty cancelled stream does not persist a blank assistant turn
      await capturedOnComplete!({
        content: '   ',
        route: 'direct',
        citations: [],
        sources: [],
        interrupts: [],
        cancelled: true,
      });
      expect(mockPrisma.aiMessage.createMany).toHaveBeenCalledTimes(2);
    });

    it('executes synchronous chat, persists sources, and forwards cancel & HITL resume', async () => {
      const result = await chatService.execute(mockUserId, {
        chatId: mockChatId,
        query: 'Explain theorem',
        spaceType: 'personal',
      });

      expect(result.response?.summary).toBe('Authoritative AI response');
      expect(result.chatId).toBe(mockChatId);
      expect(result.title).toBe('Existing Chat');

      await threadService.cancel(mockUserId, mockChatId);
      expect(mockEngine.cancelThread).toHaveBeenCalledWith(
        mockPersonalSpaceId,
        mockChatId,
      );

      const resumed = await chatService.resumeSync(mockUserId, {
        chatId: mockChatId,
        decision: { approved: true },
        spaceType: 'personal',
      });
      expect(resumed.response.summary).toBe('Approved action result');
      expect(mockEngine.resumeSync).toHaveBeenCalledWith(
        expect.objectContaining({
          chat_id: mockChatId,
          space_id: mockPersonalSpaceId,
          decision: { approved: true },
        }),
      );
    });

    it('reuses existing global chatId when both chatId and pageId are supplied, and creates page-linked sessions for new editor chats', async () => {
      mockPrisma.page.findFirst.mockResolvedValue({
        id: mockPageId,
        title: 'Introduction',
        spaceId: mockPersonalSpaceId,
      });
      mockPrisma.aiChat.findFirst.mockResolvedValueOnce(
        makeChatRecord({ id: mockChatId, title: 'Global Research Thread' }),
      );

      await chatService.stream(
        mockUserId,
        {
          chatId: mockChatId,
          pageId: mockPageId,
          query: 'Continue global chat in editor',
          spaceType: 'personal',
        },
        mockReply,
      );

      expect(mockPrisma.aiChat.create).not.toHaveBeenCalled();
      expect(mockEngine.chatStream).toHaveBeenLastCalledWith(
        expect.objectContaining({
          chat_id: mockChatId,
          page_id: mockPageId,
        }),
        mockReply,
        expect.any(Object),
      );

      await chatService.stream(
        mockUserId,
        {
          pageId: mockPageId,
          query: 'Fresh editor chat session',
          spaceType: 'personal',
        },
        mockReply,
      );

      expect(mockPrisma.aiChat.create).toHaveBeenCalledTimes(1);
      expect(mockPrisma.aiChat.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdById: mockUserId,
            spaceId: mockPersonalSpaceId,
            pageId: mockPageId,
            title: 'Fresh editor chat session',
          }),
        }),
      );
    });

    it('resolves both direct documentIds and attached_sources into RAG document IDs and enriched source metadata', async () => {
      mockPrisma.fileNode.findMany.mockImplementation(async (rawArgs) => {
        const ids =
          (rawArgs as { where?: { id?: { in?: string[] } } } | undefined)?.where
            ?.id?.in ?? [];
        const rows: Array<{ id: string; metadata: unknown }> = [];
        if (ids.includes('file-direct-1')) {
          rows.push({
            id: 'file-direct-1',
            metadata: { ragDocId: 'rag-direct-1' },
          });
        }
        if (ids.includes('file-att-2')) {
          rows.push({
            id: 'file-att-2',
            metadata: { ragDocId: 'rag-att-2' },
          });
        }
        return rows;
      });

      mockPrisma.libraryItem.findMany.mockResolvedValue([
        {
          id: 'item-1',
          title: 'Attention Is All You Need',
          metadata: { ragDocId: 'rag-item-1' },
          attachments: [
            {
              fileId: 'file-att-1',
              attachmentType: 'primary_pdf',
              metadata: null,
            },
          ],
        },
        {
          id: 'item-2',
          title: 'Deep Residual Learning',
          metadata: null,
          attachments: [
            {
              fileId: 'file-att-2',
              attachmentType: 'primary_pdf',
              metadata: null,
            },
          ],
        },
      ]);

      await chatService.execute(mockUserId, {
        chatId: mockChatId,
        query: 'Compare these papers',
        spaceType: 'personal',
        documentIds: ['file-direct-1', 'item-1'],
        context: {
          attached_sources: [
            { kind: 'paper', item_id: 'item-1' },
            { kind: 'library', item_id: 'item-2' },
          ],
        },
      });

      const sentRequest = mockEngine.chatSync.mock.calls[0]?.[0];
      expect(sentRequest?.document_ids).toEqual(
        expect.arrayContaining(['rag-direct-1', 'rag-item-1', 'rag-att-2']),
      );
      expect(sentRequest?.context?.attached_sources).toEqual([
        {
          kind: 'paper',
          title: 'Attention Is All You Need',
          source_id: 'rag-item-1',
          source_type: 'file',
          item_id: 'item-1',
          file_id: 'file-att-1',
          has_pdf: true,
          indexed: true,
        },
        {
          kind: 'library',
          title: 'Deep Residual Learning',
          source_id: 'rag-att-2',
          source_type: 'file',
          item_id: 'item-2',
          file_id: 'file-att-2',
          has_pdf: true,
          indexed: true,
        },
      ]);

      await expect(
        documentAccess.resolveChatDocuments([], undefined),
      ).resolves.toEqual({
        resolvedDocumentIds: [],
        enrichedSources: [],
      });
    });
  });
});

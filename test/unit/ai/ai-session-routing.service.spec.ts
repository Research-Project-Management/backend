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
import { SpaceAccessService } from '@/modules/ai/access/services/space.service';
import { isGenericChatTitle } from '@/modules/ai/chat/domain/title.domain';
import { AppendMessagesDto } from '@/modules/ai/chat/dto/session.dto';
import type { ChatService } from '@/modules/ai/chat/services/chat.service';
import { PaperChatService } from '@/modules/ai/chat/services/paper.service';
import type { SessionService } from '@/modules/ai/chat/services/session.service';
import type { ThreadService } from '@/modules/ai/chat/services/thread.service';
import { translateEngineSseFrame } from '@/modules/ai/engine/domain/stream.mapper';
import type { IAiEnginePort } from '@/modules/ai/engine/engine.port';
import type { StreamCompletionResult } from '@/modules/ai/engine/types/engine.type';
import { KnowledgeEventListener } from '@/modules/ai/knowledge/processors/knowledge.listener';
import type { KnowledgeQueueProducer } from '@/modules/ai/knowledge/processors/knowledge.producer';
import type { KnowledgeIngestService } from '@/modules/ai/knowledge/services/ingest.service';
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

describe('AI Session Lifecycle, Intent Routing & PaperChat', () => {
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

  describe('Session lifecycle, Pagination, Space projectId & AiFacade', () => {
    it('deletes Python AI checkpointer threads on deleteChat and clearMemory', async () => {
      await sessionService.deleteChat(mockChatId, mockUserId);
      expect(mockEngine.deleteThread).toHaveBeenCalledWith(
        mockUserId,
        mockChatId,
      );

      await sessionService.clearMemory(mockUserId);
      expect(mockEngine.deleteSpaceThreads).toHaveBeenCalledWith(mockUserId);
    });

    it('derives projectId strictly from space.projectId without guessing personal space UUIDs', async () => {
      jest
        .spyOn(SpaceAccessService.prototype, 'hasSpaceOrProjectAccess')
        .mockResolvedValue(true);
      mockPrisma.aiChat.findFirst.mockResolvedValueOnce(
        makeChatRecord({
          spaceId: mockPersonalSpaceId,
          space: { projectId: null },
        }),
      );
      const personalChat = await sessionService.getChat(mockChatId, mockUserId);
      expect(personalChat.spaceId).toBe(mockPersonalSpaceId);
      expect(personalChat.projectId).toBeNull();

      mockPrisma.aiChat.findFirst.mockResolvedValueOnce(
        makeChatRecord({
          spaceId: mockProjectId,
          space: { projectId: mockProjectId },
        }),
      );
      const projectChat = await sessionService.getChat(mockChatId, mockUserId);
      expect(projectChat.spaceId).toBe(mockProjectId);
      expect(projectChat.projectId).toBe(mockProjectId);
    });

    it('paginates chat messages, clamps skip/limit bounds, and rejects unauthorized chat owners', async () => {
      const msgCreatedAt = new Date('2026-03-01T10:00:00.000Z');
      mockPrisma.aiMessage.findMany.mockResolvedValue([
        {
          id: 'msg-3',
          chatId: mockChatId,
          role: 'user',
          content: 'Question 2',
          sources: [{ title: 'Paper A' }],
          widgets: [],
          createdAt: msgCreatedAt,
        },
        {
          id: 'msg-4',
          chatId: mockChatId,
          role: 'assistant',
          content: 'Answer 2',
          sources: [{ source: 'doc-1', title: 'Paper A' }],
          widgets: [],
          createdAt: msgCreatedAt,
        },
      ]);
      mockPrisma.aiMessage.count.mockResolvedValue(42);

      const controller = new SessionController(sessionService);
      const result = await controller.getChatMessages(
        mockChatId,
        mockUserId,
        20,
        10,
      );

      expect(result).toEqual({
        total: 42,
        messages: [
          {
            id: 'msg-3',
            role: 'user',
            content: 'Question 2',
            sources: undefined,
            attachments: [{ title: 'Paper A' }],
            widgets: [],
            createdAt: '2026-03-01T10:00:00.000Z',
          },
          {
            id: 'msg-4',
            role: 'assistant',
            content: 'Answer 2',
            sources: [{ source: 'doc-1', title: 'Paper A' }],
            attachments: undefined,
            widgets: [],
            createdAt: '2026-03-01T10:00:00.000Z',
          },
        ],
      });

      await sessionService.getChatMessages(mockChatId, mockUserId, {
        limit: 999,
        skip: -5,
      });
      expect(mockPrisma.aiMessage.findMany).toHaveBeenLastCalledWith({
        where: { chatId: mockChatId },
        orderBy: { createdAt: 'asc' },
        skip: 0,
        take: 200,
      });

      mockPrisma.aiChat.findFirst.mockResolvedValueOnce(null);
      await expect(
        sessionService.getChatMessages(mockChatId, mockUserId, {
          limit: 10,
          skip: 0,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('AiFacade.generate executes stateless direct call for CLSI helpers', async () => {
      const res = await aiFacade.generate({
        prompt: 'Fix LaTeX error',
        systemInstruction: 'You are a LaTeX helper',
        temperature: 0.2,
        userId: mockUserId,
        spaceId: mockUserId,
      });

      expect(res).toEqual({ text: 'Authoritative AI response' });
      expect(mockEngine.chatSync).toHaveBeenCalledWith(
        expect.objectContaining({
          space_id: mockUserId,
          stateless: true,
          intent_hint: 'direct',
          context: { temperature: 0.2 },
        }),
      );
    });
  });

  describe('Intent routing, Widgets persistence, PaperChat & BYOK', () => {
    it('routes editor_agent and latex intent hints cleanly while falling back when docs/domains attached', () => {
      expect(normalizeIntentHint('editor_agent', false, false)).toBe(
        'editor_agent',
      );
      expect(normalizeIntentHint('editor', true, true)).toBe('editor_agent');
      expect(normalizeIntentHint('latex', false, false)).toBe('editor_agent');
      expect(normalizeIntentHint('latex', true, false)).toBeNull();
    });

    it('persists editor_patches widgets on stream completion', async () => {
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
          query: 'Fix brace mismatch',
          intentHint: 'editor_agent',
        },
        mockReply,
      );

      const widgetPayload = [
        {
          type: 'editor_patches',
          title: 'Proposed LaTeX Edit',
          patches: [
            {
              id: 'p1',
              filePath: 'main.tex',
              title: 'Close brace',
              searchText: '\\section{Intro',
              replaceText: '\\section{Intro}',
            },
          ],
        },
      ];

      await capturedOnComplete!({
        content: 'Closed missing brace on line 4.',
        route: 'editor_agent',
        citations: [],
        sources: [],
        widgets: widgetPayload,
        interrupts: [],
        cancelled: false,
      });

      const msgCalls = mockPrisma.aiMessage.createMany.mock.calls;
      const lastMsgCall = msgCalls[msgCalls.length - 1]?.[0];
      expect(lastMsgCall?.data).toEqual([
        expect.objectContaining({
          chatId: mockChatId,
          role: 'assistant',
          content: 'Closed missing brace on line 4.',
          widgets: widgetPayload,
        }),
      ]);
    });

    it('forwards resolved projectId to engine context for project_agent', async () => {
      mockPrisma.space.findFirst.mockResolvedValue({
        id: 'space-proj-1',
        type: 'project',
        ownerUserId: null,
        projectId: mockProjectId,
      });
      mockPrisma.project.findFirst.mockResolvedValue({
        id: mockProjectId,
        space: { id: 'space-proj-1' },
      });

      await chatService.execute(mockUserId, {
        spaceId: mockProjectId,
        query: 'Show overdue tasks',
        intentHint: 'project',
      });

      const chatSyncCalls = mockEngine.chatSync.mock.calls;
      const sentReq = chatSyncCalls[chatSyncCalls.length - 1]?.[0];
      expect(sentReq?.intent_hint).toBe('project_agent');
      expect(sentReq?.context?.project_id).toBe(mockProjectId);
    });

    it('encrypts BYOK API key at rest, masks client view, and decrypts llm_override for AI Engine', () => {
      const stored = mergeAndEncryptEditorConfig(
        { vimMode: true },
        {
          aiByok: {
            enabled: true,
            provider: 'openrouter',
            model: 'anthropic/claude-3.7-sonnet',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: 'sk-or-v1-secret987654321',
          },
        },
      ) as Record<string, unknown>;

      const storedByok = stored.aiByok as Record<string, unknown>;
      expect(storedByok.enabled).toBe(true);
      expect(storedByok.activeProvider).toBe('openrouter');
      const storedProviders = storedByok.providers as Record<
        string,
        Record<string, unknown>
      >;
      const storedOpenRouter = storedProviders.openrouter;
      expect(storedOpenRouter.encryptedApiKey).toBeDefined();
      expect(storedOpenRouter.encryptedApiKey).not.toContain('secret987654321');
      expect(storedOpenRouter.apiKeyHint).toBe('sk-o••••4321');

      const clientSafe = sanitizeEditorConfigForClient(
        stored as unknown as Parameters<
          typeof sanitizeEditorConfigForClient
        >[0],
      ) as Record<string, unknown>;
      expect(clientSafe.aiByok).toEqual({
        enabled: true,
        activeProvider: 'openrouter',
        providers: {
          openrouter: {
            id: 'openrouter',
            name: 'OpenRouter',
            provider: 'openrouter',
            model: 'anthropic/claude-3.7-sonnet',
            baseUrl: 'https://openrouter.ai/api/v1',
            hasApiKey: true,
            apiKeyHint: 'sk-o••••4321',
          },
        },
        provider: 'openrouter',
        model: 'anthropic/claude-3.7-sonnet',
        baseUrl: 'https://openrouter.ai/api/v1',
        hasApiKey: true,
        apiKeyHint: 'sk-o••••4321',
      });

      const resolved = resolveDecryptedLlmOverride(stored);
      expect(resolved).toEqual({
        api_key: 'sk-or-v1-secret987654321',
        credential_id: 'openrouter',
        model: 'anthropic/claude-3.7-sonnet',
        base_url: 'https://openrouter.ai/api/v1',
      });
    });

    it('PaperChatService delegates to ChatService so paper chats persist sessions, META, and messages', async () => {
      const resolvePaperTarget = jest.fn().mockResolvedValue({
        spaceId: mockUserId,
        title: 'Adam: A Method for Stochastic Optimization',
        authors: ['Diederik P. Kingma', 'Jimmy Ba'],
        year: 2015,
        doi: '10.48550/arXiv.1412.6980',
        abstract:
          'We introduce Adam, an algorithm for first-order gradient-based optimization.',
        itemId: 'paper-adam-1',
        fileId: 'file-adam-1',
        ragDocId: 'file-adam-1',
      });
      const paperChatService = new PaperChatService(
        chatService,
        fromPartial({
          resolvePaperTarget,
        }),
      );

      await paperChatService.stream(
        mockUserId,
        'paper-adam-1',
        { query: 'tóm tắt tài liệu' },
        mockReply,
      );

      expect(resolvePaperTarget).toHaveBeenCalledWith(
        mockUserId,
        'paper-adam-1',
      );
      expect(mockPrisma.aiChat.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: 'Adam: A Method for Stochastic Optimization',
          }),
        }),
      );
      const streamCalls = mockEngine.chatStream.mock.calls;
      const lastCall = streamCalls[streamCalls.length - 1];
      const sentReq = lastCall?.[0];
      const streamOpts = lastCall?.[2];

      expect(sentReq?.messages?.[0]?.role).toBe('system');
      expect(sentReq?.messages?.[0]?.content).toContain(
        'Adam: A Method for Stochastic Optimization',
      );
      expect(streamOpts?.initialFrames?.[0]).toContain('"type":"meta"');
      expect(typeof streamOpts?.onComplete).toBe('function');
    });

    it('routes experiment hints to experiment_agent, emits traceId on run.started/finished, refreshes MCP, and handles purge/timeline events', async () => {
      expect(normalizeIntentHint('experiment_agent', false, false)).toBe(
        'experiment_agent',
      );
      expect(normalizeIntentHint('experiment', false, false)).toBe(
        'experiment_agent',
      );
      expect(normalizeIntentHint('experiments', false, false)).toBe(
        'experiment_agent',
      );
      expect(normalizeIntentHint('experiment', true, false)).toBeNull();

      const started = translateEngineSseFrame(
        'run.started',
        JSON.stringify({ trace_id: 'tr-abc-123' }),
      );
      expect(started.clientFrames).toHaveLength(1);
      expect(started.clientFrames[0]).toContain('"traceId":"tr-abc-123"');

      const finished = translateEngineSseFrame(
        'run.finished',
        JSON.stringify({ route: 'experiment_agent', trace_id: 'tr-abc-123' }),
      );
      expect(finished.clientFrames[0]).toContain('"traceId":"tr-abc-123"');

      const spaceAccess = fromPartial<SpaceAccessService>({
        resolveSpace: jest.fn().mockResolvedValue({
          spaceId: mockProjectId,
          projectId: mockProjectId,
          projectRole: 'owner',
        }),
      });
      const workspaceController = new WorkspaceController(
        spaceAccess,
        chatService,
        mockEngine,
      );
      const refreshed = await workspaceController.refreshMcpServer(
        mockUserId,
        'zotero',
        mockProjectId,
      );
      expect(mockEngine.refreshMcpServer).toHaveBeenCalledWith(
        mockProjectId,
        'zotero',
      );
      expect(refreshed.tool_count).toBe(3);

      const mockIngest = fromPartial<KnowledgeIngestService>({
        purgeDeletedSpace: jest.fn().mockResolvedValue(undefined),
        syncTimelineDigest: jest.fn().mockResolvedValue(undefined),
        removeTimelineDigest: jest.fn().mockResolvedValue(undefined),
      });
      const mockProducer = fromPartial<KnowledgeQueueProducer>({
        enqueueTimelineDigest: jest.fn().mockResolvedValue(true),
      });
      const listener = new KnowledgeEventListener(mockIngest, mockProducer);

      await listener.handleProjectPermanentlyDeleted({
        projectId: mockProjectId,
      });
      expect(mockIngest.purgeDeletedSpace).toHaveBeenCalledWith(mockProjectId);

      await listener.handleProjectTimelineUpdated({
        projectId: mockProjectId,
        events: [
          {
            source_id: 'upd-1',
            source_type: 'project_doc',
            title: 'Project status: on_track',
            effective_at: '2026-12-14T00:00:00.000Z',
            summary: 'All milestones moving smoothly',
            lifecycle_status: 'active',
          },
        ],
      });
      expect(mockProducer.enqueueTimelineDigest).toHaveBeenCalledWith({
        space_id: mockProjectId,
        digest_source_id: 'project-status-updates',
        period_label: 'Project Status Timeline',
        events: [
          {
            source_id: 'upd-1',
            source_type: 'project_doc',
            title: 'Project status: on_track',
            effective_at: '2026-12-14T00:00:00.000Z',
            summary: 'All milestones moving smoothly',
            lifecycle_status: 'active',
          },
        ],
      });
    });
  });
});

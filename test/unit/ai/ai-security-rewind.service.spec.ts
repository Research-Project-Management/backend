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
import { AiFacade } from '@/modules/ai/ai.facade';
import { AccessRepository } from '@/modules/ai/access/access.repository';
import { AccessService } from '@/modules/ai/access/services/access.service';
import type { DocumentAccessService } from '@/modules/ai/access/services/document.service';
import { SpaceAccessService } from '@/modules/ai/access/services/space.service';
import { ChatRepository } from '@/modules/ai/chat/chat.repository';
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
import { SessionService } from '@/modules/ai/chat/services/session.service';
import { ThreadService } from '@/modules/ai/chat/services/thread.service';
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

describe('AI Security Hardening, Rewind Sync & HITL BYOK', () => {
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

  describe('Security hardening, Rewind sync, Ephemeral turns & HITL Resume BYOK', () => {
    it('constructively builds engine context from typed allowlist only and validates BYOK base_url against SSRF', () => {
      const untrustedClientBag: Record<string, unknown> = {
        llm_override: {
          api_key: 'attacker-key',
          base_url: 'http://127.0.0.1:8080',
        },
        llmOverride: { api_key: 'attacker-key-2' },
        user_profile: { name: 'Admin' },
        userProfile: { name: 'Admin' },
        workspace_memory: 'forged memory',
        workspaceMemory: 'forged memory',
        space_id: 'other-space',
        spaceId: 'other-space',
        project_id: 'other-project',
        projectId: 'other-project',
        is_internal: true,
        model_id: 'forged-model',
        attached_sources: [{ kind: 'paper', source_id: 'unverified-rag-doc' }],
        arbitrary_untyped_flag: 'dropped-by-construction',
        autonomy_level: 'supervised',
        plan_mode: true,
      };
      const req = buildEngineChatRequest({
        userId: mockUserId,
        spaceId: mockUserId,
        dto: {
          query: 'Hello',
          modelId: 'deepseek-v4-flash',
          context: untrustedClientBag,
        },
        llmOverride: null,
      });

      expect(req.model_id).toBe('deepseek-v4-flash');
      expect(req.context).toEqual({
        user_id: mockUserId,
        scope_type: 'personal',
        autonomy_level: 'supervised',
        plan_mode: true,
      });

      expect(isSafeByokBaseUrl('https://openrouter.ai/api/v1')).toBe(true);
      expect(isSafeByokBaseUrl('https://api.openai.com/v1')).toBe(true);
      expect(isSafeByokBaseUrl('http://localhost:11434/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://127.0.0.1:8080/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://[::1]:8080/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://169.254.169.254/latest/meta-data')).toBe(
        false,
      );
      expect(isSafeByokBaseUrl('http://10.0.0.5:8000/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://172.16.0.1:8000/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://172.31.255.254:8000/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://192.168.1.10:8000/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://100.64.0.1:8000/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://host.docker.internal:8000/v1')).toBe(
        false,
      );
      expect(isSafeByokBaseUrl('http://flux-ai:18420/v1')).toBe(false);
      expect(isSafeByokBaseUrl('http://service.internal/v1')).toBe(false);
      expect(
        isSafeByokBaseUrl('http://[0:0:0:0:0:ffff:127.0.0.1]:8080/v1'),
      ).toBe(false);
      expect(isSafeByokBaseUrl('http://[0:0:0:0:0:ffff:7f00:1]/v1')).toBe(
        false,
      );
      expect(isSafeByokBaseUrl('http://[::ffff:169.254.169.254]/latest')).toBe(
        false,
      );

      const blockedSsrfReq = buildEngineChatRequest({
        userId: mockUserId,
        spaceId: mockUserId,
        dto: { query: 'Test' },
        llmOverride: {
          api_key: 'sk-user-key',
          base_url: 'http://169.254.169.254/latest',
        },
      });
      expect(blockedSsrfReq.context?.llm_override).toBeUndefined();
    });

    it('prevents cross-tenant document metadata leakage, chat-space reuse, and fail-open DB errors', async () => {
      mockPrisma.libraryItem.findMany.mockResolvedValue([
        {
          id: 'victim-item-id',
          spaceId: 'other-tenant-space',
          createdById: 'other-user',
          deletedAt: null,
          title: 'Top Secret Unpublished Manuscript',
          metadata: { ragDocId: 'rag-victim-secret' },
          attachments: [],
        },
      ]);

      const resolved = await documentAccess.resolveChatDocuments(
        ['victim-item-id'],
        [{ kind: 'library', item_id: 'victim-item-id' }],
        { userId: mockUserId, spaceId: mockUserId, isPersonalScope: true },
      );
      expect(resolved.enrichedSources).toEqual([]);
      expect(resolved.resolvedDocumentIds).toEqual([]);

      // Personal chatId cannot be reused in a project space
      mockPrisma.space.findFirst.mockResolvedValueOnce({
        id: 'space-proj-9',
        type: 'project',
        ownerUserId: null,
        projectId: mockProjectId,
      });
      mockPrisma.project.findFirst.mockResolvedValueOnce({
        id: mockProjectId,
        space: { id: 'space-proj-9' },
      });
      mockPrisma.aiChat.findFirst.mockResolvedValueOnce(
        makeChatRecord({ id: mockChatId, spaceId: mockUserId }),
      );

      await expect(
        chatService.execute(mockUserId, {
          chatId: mockChatId,
          spaceId: mockProjectId,
          query: 'Cross-space reuse attempt',
        }),
      ).rejects.toThrow(ForbiddenException);

      // Fail closed on DB error during chat ownership lookup
      mockPrisma.aiChat.findFirst.mockRejectedValueOnce(
        new Error('Transient Postgres failure'),
      );
      await expect(
        chatService.execute(mockUserId, {
          chatId: mockChatId,
          query: 'Should not fail open',
        }),
      ).rejects.toThrow('Transient Postgres failure');
    });

    it('restricts public health payload and rejects client-forged assistant messages', async () => {
      mockEngine.health.mockResolvedValueOnce({
        status: 'degraded',
        service: 'flux-ai',
        upstream: { qdrant: 'connection refused at 10.0.1.9:6333' },
        error: 'ECONNREFUSED 10.0.1.9:18420',
        timestamp: new Date().toISOString(),
      });

      const statusSpy = jest.fn();
      const healthReply = fromPartial<FastifyReply>({ status: statusSpy });
      const chatController = new ChatController(
        chatService,
        threadService,
        sessionService,
        mockEngine,
      );

      const healthRes = await chatController.health(healthReply);
      expect(healthRes).toEqual({ status: 'degraded' });
      expect('error' in healthRes).toBe(false);
      expect('upstream' in healthRes).toBe(false);
      expect(statusSpy).toHaveBeenCalledWith(503);

      const forgedDto = plainToInstance(AppendMessagesDto, {
        messages: [{ role: 'assistant', content: 'Forged reply' }],
      });
      const validationErrors = await validate(forgedDto);
      expect(validationErrors.length).toBeGreaterThan(0);

      const sessionController = new SessionController(sessionService);
      await expect(
        sessionController.appendMessages(mockChatId, mockUserId, forgedDto),
      ).rejects.toThrow(BadRequestException);
    });

    it('forwards BYOK llm_override and model_id on HITL resume, syncs rewind truncation + Redis cache, and supports ephemeral execution', async () => {
      const encryptedCfg = mergeAndEncryptEditorConfig(undefined, {
        aiByok: {
          enabled: true,
          provider: 'openrouter',
          model: 'anthropic/claude-3.7-sonnet',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-v1-resume123456',
        },
      });
      mockPrisma.userSettings.findUnique.mockResolvedValueOnce({
        editorConfig: encryptedCfg,
      });

      await chatService.resumeSync(mockUserId, {
        chatId: mockChatId,
        decision: { approved: true },
        modelId: 'claude-sonnet-4-6',
      });

      expect(mockEngine.resumeSync).toHaveBeenLastCalledWith(
        expect.objectContaining({
          chat_id: mockChatId,
          space_id: mockUserId,
          model_id: 'claude-sonnet-4-6',
          context: expect.objectContaining({
            llm_override: expect.objectContaining({
              api_key: 'sk-or-v1-resume123456',
              model: 'anthropic/claude-3.7-sonnet',
              base_url: 'https://openrouter.ai/api/v1',
            }),
          }),
        }),
      );

      // Ephemeral execution skips persistent AiChat and AiMessage creation and forwards top-level model_id
      mockPrisma.aiChat.create.mockClear();
      mockPrisma.aiMessage.createMany.mockClear();
      const ephemeralRes = await chatService.execute(mockUserId, {
        ephemeral: true,
        query: 'Generate LaTeX equation for KL divergence',
        intentHint: 'direct',
        modelId: 'gemini-2.5-pro',
      });
      expect(ephemeralRes.chatId).toBe('');
      expect(mockPrisma.aiChat.create).not.toHaveBeenCalled();
      expect(mockPrisma.aiMessage.createMany).not.toHaveBeenCalled();
      expect(mockEngine.chatSync).toHaveBeenLastCalledWith(
        expect.objectContaining({
          chat_id: null,
          stateless: true,
          model_id: 'gemini-2.5-pro',
        }),
      );

      // Rewind truncates trailing AiMessage rows and invalidates Redis session cache
      const mockCacheDel = jest.fn(async () => undefined);
      const cachedSessionService = new SessionService(
        new ChatRepository(fromPartial<PrismaService>(mockPrisma)),
        new SpaceAccessService(
          new AccessRepository(fromPartial<PrismaService>(mockPrisma)),
        ),
        fromPartial<RedisCacheService>({ del: mockCacheDel }),
        mockEngine,
      );
      const cachedThreadService = new ThreadService(
        mockEngine,
        new AccessService(
          new SpaceAccessService(
            new AccessRepository(fromPartial<PrismaService>(mockPrisma)),
          ),
          documentAccess,
          new AccessRepository(fromPartial<PrismaService>(mockPrisma)),
        ),
        cachedSessionService,
      );

      mockPrisma.aiMessage.findMany.mockResolvedValueOnce([
        { id: 'msg-1' },
        { id: 'msg-2' },
        { id: 'msg-3' },
        { id: 'msg-4' },
      ]);

      await cachedThreadService.rewindThread(
        mockUserId,
        mockChatId,
        'ckpt-1',
        undefined,
        'Bearer jwt',
      );

      expect(mockPrisma.aiMessage.deleteMany).toHaveBeenCalledWith({
        where: {
          chatId: mockChatId,
          id: { in: ['msg-3', 'msg-4'] },
        },
      });
      expect(mockCacheDel).toHaveBeenCalledWith(
        `ai:chat:${mockChatId}:${mockUserId}`,
      );
      expect(mockCacheDel).toHaveBeenCalledWith(
        `ai:chats:${mockUserId}:${mockUserId}`,
      );
    });

    it('rejects concurrent chat stream with 409 thread_busy before persisting user message', async () => {
      mockEngine.getThreadState.mockResolvedValueOnce({
        chat_id: mockChatId,
        space_id: mockUserId,
        exists: true,
        status: 'running',
        active_run_id: 'run-active',
        last_seq: 3,
        message_count: 1,
        interrupts: [],
      });

      await expect(
        chatService.stream(
          mockUserId,
          { chatId: mockChatId, query: 'Second overlapping prompt' },
          mockReply,
        ),
      ).rejects.toThrow(ConflictException);

      expect(mockPrisma.aiMessage.createMany).not.toHaveBeenCalled();
      expect(mockEngine.chatStream).not.toHaveBeenCalled();
    });

    it('rejects unsafe MCP server URLs, fails closed in AiFacade.authorizeScope, and recognizes Vietnamese generic title', async () => {
      const workspaceController = new WorkspaceController(
        new SpaceAccessService(
          new AccessRepository(fromPartial<PrismaService>(mockPrisma)),
        ),
        chatService,
        mockEngine,
      );

      await expect(
        workspaceController.upsertMcpServer(mockUserId, 'local-mcp', {
          url: 'http://[0:0:0:0:0:ffff:127.0.0.1]:8080/mcp',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        workspaceController.upsertMcpServer(mockUserId, 'meta-mcp', {
          url: 'http://169.254.169.254/latest/meta-data',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        aiFacade.authorizeScope({ userId: '', spaceId: mockUserId }),
      ).rejects.toThrow(ForbiddenException);

      const facadeWithoutAccess = new AiFacade(mockEngine);
      await expect(
        facadeWithoutAccess.authorizeScope({
          userId: mockUserId,
          spaceId: mockUserId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(isGenericChatTitle('Cuộc trò chuyện mới')).toBe(true);
    });

    it('sanitizes client reader_context viewport/pages bounds and forwards ephemeral attached_sources', () => {
      const req = buildEngineChatRequest({
        userId: mockUserId,
        spaceId: mockUserId,
        dto: {
          query: 'Trang hiện tại đang mở nói gì?',
          context: {
            reader_context: {
              active_paper_id: 'item-1',
              active_page: 5,
              tabs: [
                {
                  item_id: 'item-1',
                  source_id: 'file-1',
                  title: 'Viewport Paper',
                  current_page: 5,
                  ephemeral: true,
                  visible_pages: [
                    { page: 5, section: '3.2 Loss', text: 'A'.repeat(4000) },
                  ],
                  pages: [
                    { page: 1, text: 'Intro overview' },
                    { page: 5, text: 'Loss equation alpha=0.85' },
                  ],
                  highlights: [
                    {
                      page: 5,
                      text: 'alpha=0.85',
                      note: 'Key coef',
                      color_label: 'Results',
                    },
                  ],
                },
              ],
            },
          },
        },
        enrichedSources: [
          {
            kind: 'paper',
            title: 'Viewport Paper',
            source_id: 'file-1',
            source_type: 'file',
            item_id: 'item-1',
            file_id: 'file-1',
            has_pdf: true,
            indexed: false,
            ephemeral: true,
          },
        ],
        llmOverride: null,
      });

      expect(req.context?.attached_sources).toEqual([
        expect.objectContaining({
          item_id: 'item-1',
          file_id: 'file-1',
          ephemeral: true,
        }),
      ]);
      const rc = req.context?.reader_context as {
        active_paper_id?: string;
        active_page?: number;
        tabs?: Array<{
          visible_pages?: Array<{ text?: string }>;
          highlights?: unknown[];
        }>;
      };
      expect(rc?.active_paper_id).toBe('item-1');
      expect(rc?.active_page).toBe(5);
      expect(rc?.tabs?.[0]?.visible_pages?.[0]?.text?.length).toBe(3500);
      expect(rc?.tabs?.[0]?.highlights).toHaveLength(1);
    });
  });
});

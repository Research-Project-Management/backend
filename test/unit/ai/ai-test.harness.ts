import { fromPartial } from '@total-typescript/shoehorn';
import type { FastifyReply } from 'fastify';
import type { PrismaService } from '@/core';
import { AiFacade } from '@/modules/ai/ai.facade';
import { AccessRepository } from '@/modules/ai/access/access.repository';
import { AccessService } from '@/modules/ai/access/services/access.service';
import { DocumentAccessService } from '@/modules/ai/access/services/document.service';
import { SpaceAccessService } from '@/modules/ai/access/services/space.service';
import { ChatRepository } from '@/modules/ai/chat/chat.repository';
import { ChatService } from '@/modules/ai/chat/services/chat.service';
import { SessionService } from '@/modules/ai/chat/services/session.service';
import { ThreadService } from '@/modules/ai/chat/services/thread.service';
import { TitleService } from '@/modules/ai/chat/services/title.service';
import type { IAiEnginePort } from '@/modules/ai/engine/engine.port';
import type { ResolvedAddress } from '@/modules/ai/chat/domain/url.validator';

export interface MockChatRecord {
  id: string;
  createdById: string;
  spaceId: string;
  pageId?: string | null;
  title: string;
  documentIds: string[];
  messages: unknown[];
  space?: { projectId: string | null; type: 'personal' | 'project' } | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockAiChatCreateArgs {
  data: {
    createdById?: string;
    spaceId?: string;
    pageId?: string;
    title?: string;
    documentIds?: string[];
  };
}

export interface MockAiMessageCreateManyArgs {
  data: Array<{
    chatId: string;
    role: string;
    content: string;
    sources?: unknown[];
    widgets?: unknown[];
  }>;
}

export const mockUserId = '11111111-1111-1111-1111-111111111111';
export const mockChatId = '22222222-2222-2222-2222-222222222222';
export const mockProjectId = '33333333-3333-3333-3333-333333333333';
export const mockPageId = '44444444-4444-4444-4444-444444444444';
export const mockPersonalSpaceId = '55555555-5555-5555-5555-555555555555';

export const makeChatRecord = (
  overrides: Partial<MockChatRecord> = {},
): MockChatRecord => ({
  id: mockChatId,
  createdById: mockUserId,
  spaceId: mockPersonalSpaceId,
  title: 'Existing Chat',
  documentIds: [],
  messages: [],
  space: { projectId: null, type: 'personal' },
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

export function createAiServiceHarness() {
  const mockEngine = fromPartial<jest.Mocked<IAiEnginePort>>({
    health: jest.fn().mockResolvedValue({
      status: 'ok',
      service: 'flux-ai',
      upstream: { status: 'ok' },
      timestamp: new Date().toISOString(),
    }),
    listAgents: jest.fn().mockResolvedValue([]),
    listModels: jest.fn().mockResolvedValue([]),
    chatSync: jest.fn().mockResolvedValue({
      response: {
        route: 'rag_agent',
        status: 'completed',
        summary: 'Authoritative AI response',
        blocks: [
          {
            id: 'block-1',
            type: 'paragraph',
            content: 'Authoritative AI response',
          },
        ],
        citations: [{ source_id: 'doc-1', title: 'Report', page: 1 }],
      },
      content: 'Authoritative AI response',
      route: 'rag_agent',
      status: 'completed',
      citations: [{ source_id: 'doc-1', title: 'Report', page: 1 }],
      sources: [{ source: 'doc-1 (p.1)', title: 'Report', page: 1 }],
      interrupts: [],
      usage: {},
      trace_id: 'trace-1',
    }),
    chatStream: jest.fn().mockResolvedValue(undefined),
    resumeSync: jest.fn().mockResolvedValue({
      response: {
        route: 'project_agent',
        status: 'completed',
        summary: 'Approved action result',
        blocks: [
          {
            id: 'block-1',
            type: 'paragraph',
            content: 'Approved action result',
          },
        ],
      },
      content: 'Approved action result',
      route: 'project_agent',
      status: 'completed',
      citations: [],
      sources: [],
      interrupts: [],
      usage: {},
      trace_id: 'trace-resume',
    }),
    resumeStream: jest.fn().mockResolvedValue(undefined),
    followStream: jest.fn().mockResolvedValue(undefined),
    getThreadState: jest.fn().mockResolvedValue({
      chat_id: mockChatId,
      space_id: mockPersonalSpaceId,
      exists: true,
      status: 'idle',
      active_run_id: null,
      last_seq: 0,
      message_count: 0,
      interrupts: [],
    }),
    cancelThread: jest.fn().mockResolvedValue(undefined),
    revertTurn: jest.fn().mockResolvedValue({
      trace_id: 'trace-1',
      space_id: mockPersonalSpaceId,
      reverted_count: 0,
      results: [],
    }),
    listThreadCheckpoints: jest.fn().mockResolvedValue({
      chat_id: 'chat-1',
      space_id: mockPersonalSpaceId,
      checkpoints: [],
    }),
    rewindThread: jest.fn().mockResolvedValue({
      chat_id: 'chat-1',
      space_id: mockPersonalSpaceId,
      target_checkpoint_id: 'ckpt-1',
      new_checkpoint_id: 'ckpt-2',
      message_count: 2,
      reverted_count: 0,
      revert_results: [],
    }),
    deleteThread: jest
      .fn()
      .mockResolvedValue({ space_id: mockPersonalSpaceId, deleted: true }),
    deleteSpaceThreads: jest.fn().mockResolvedValue({
      space_id: mockPersonalSpaceId,
      deleted: true,
      deleted_threads: 2,
    }),
    ingestDocument: jest.fn(),
    searchKnowledge: jest.fn(),
    deleteKnowledgeSource: jest.fn(),
    deleteSpaceKnowledge: jest
      .fn()
      .mockResolvedValue({ space_id: mockPersonalSpaceId, deleted: true }),
    upsertTimelineDigest: jest.fn().mockResolvedValue({
      space_id: mockPersonalSpaceId,
      digest_source_id: 'project-updates',
      period_label: 'Project Updates Timeline',
      events_included: 0,
      chunks_indexed: 0,
    }),
    clearSpaceMemory: jest.fn().mockResolvedValue({ deleted_count: 0 }),
  });

  const existingChat = makeChatRecord();

  const mockPrisma = {
    space: {
      findFirst: jest.fn<Promise<unknown>, [unknown?]>(async (input) => {
        if (
          input &&
          typeof input === 'object' &&
          'where' in input &&
          input.where &&
          typeof input.where === 'object' &&
          'id' in input.where &&
          input.where.id === mockPersonalSpaceId
        ) {
          return {
            id: mockPersonalSpaceId,
            type: 'personal',
            ownerUserId: mockUserId,
            projectId: null,
          };
        }
        return null;
      }),
      upsert: jest.fn<Promise<unknown>, [unknown?]>(async () => ({
        id: mockPersonalSpaceId,
      })),
    },
    project: {
      findFirst: jest.fn<Promise<unknown>, [unknown?]>(async () => null),
    },
    page: {
      findFirst: jest.fn<Promise<unknown>, [unknown?]>(async () => null),
    },
    pageDoc: {
      findFirst: jest.fn<Promise<unknown>, [unknown?]>(async () => null),
    },
    fileNode: {
      findMany: jest.fn<Promise<unknown[]>, [unknown?]>(async () => []),
      findFirst: jest.fn<Promise<unknown>, [unknown?]>(async () => null),
    },
    libraryItem: {
      findMany: jest.fn<Promise<unknown[]>, [unknown?]>(async () => []),
    },
    aiChat: {
      findFirst: jest.fn<Promise<MockChatRecord | null>, [unknown?]>(
        async () => existingChat,
      ),
      findUnique: jest.fn<Promise<MockChatRecord | null>, [unknown?]>(
        async () => existingChat,
      ),
      findMany: jest.fn<Promise<MockChatRecord[]>, [unknown?]>(async () => []),
      create: jest.fn<Promise<MockChatRecord>, [MockAiChatCreateArgs]>(
        async ({ data }) =>
          makeChatRecord({
            createdById: data.createdById ?? mockUserId,
            spaceId: data.spaceId ?? mockPersonalSpaceId,
            pageId: data.pageId ?? null,
            title: data.title ?? 'New Chat',
            documentIds: data.documentIds ?? [],
          }),
      ),
      update: jest.fn<Promise<MockChatRecord>, [unknown?]>(async () =>
        makeChatRecord({ title: 'Updated Chat' }),
      ),
      delete: jest.fn<Promise<{ id: string }>, [unknown?]>(async () => ({
        id: mockChatId,
      })),
      deleteMany: jest.fn<Promise<{ count: number }>, [unknown?]>(async () => ({
        count: 1,
      })),
    },
    aiMessage: {
      findMany: jest.fn<Promise<unknown[]>, [unknown?]>(async () => []),
      count: jest.fn<Promise<number>, [unknown?]>(async () => 0),
      createMany: jest.fn<
        Promise<{ count: number }>,
        [MockAiMessageCreateManyArgs]
      >(async () => ({ count: 1 })),
      deleteMany: jest.fn<Promise<{ count: number }>, [unknown?]>(async () => ({
        count: 0,
      })),
    },
    userSettings: {
      findUnique: jest.fn<Promise<unknown>, [unknown?]>(async () => null),
    },
  };

  const prismaService = fromPartial<PrismaService>(mockPrisma);
  const accessRepo = new AccessRepository(prismaService);
  const spaceAccess = new SpaceAccessService(accessRepo);
  const documentAccess = new DocumentAccessService(accessRepo, spaceAccess);
  const accessService = new AccessService(
    spaceAccess,
    documentAccess,
    accessRepo,
    async (): Promise<ResolvedAddress[]> => [{ address: '8.8.8.8', family: 4 }],
  );
  const chatRepo = new ChatRepository(prismaService);
  const sessionService = new SessionService(
    chatRepo,
    spaceAccess,
    undefined,
    mockEngine,
  );
  const titleService = new TitleService(chatRepo, sessionService, mockEngine);
  const chatService = new ChatService(
    mockEngine,
    accessService,
    sessionService,
    titleService,
  );
  const threadService = new ThreadService(
    mockEngine,
    accessService,
    sessionService,
  );
  const aiFacade = new AiFacade(mockEngine, accessService);

  const mockReply = fromPartial<FastifyReply>({
    raw: {
      writeHead: jest.fn(),
      write: jest.fn(),
      end: jest.fn(),
    },
    hijack: jest.fn(),
  });

  return {
    chatService,
    threadService,
    sessionService,
    documentAccess,
    accessService,
    aiFacade,
    mockEngine,
    mockPrisma,
    mockReply,
  };
}

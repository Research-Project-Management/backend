import { QUEUES } from '@/core/infrastructure/queue/queue.config';

export const AI_ENGINE_PORT = 'AI_ENGINE_PORT';
export const AI_FACADE = 'AI_FACADE';
export const AI_KNOWLEDGE_QUEUE = QUEUES.AI_INDEX;

export const AI_JOB_INGEST_FILE = 'ai.knowledge.ingest-file';
export const AI_JOB_DELETE_FILE = 'ai.knowledge.delete-file';
export const AI_JOB_TIMELINE_DIGEST = 'ai.knowledge.timeline-digest';
export const AI_JOB_CLEANUP_EPHEMERAL_UPLOADS =
  'ai.knowledge.cleanup-ephemeral-uploads';

export const AI_EPHEMERAL_UPLOAD_TTL_HOURS = 72;

export const AI_REDIS_KEYS = {
  userChats: (userId: string, spaceId: string) =>
    `ai:chats:${userId}:${spaceId}`,
  userChatsAll: (userId: string) => `ai:chats:${userId}:all`,
  chatSession: (chatId: string) => `ai:chat:${chatId}`,
} as const;

export const AI_ENGINE_TIMEOUTS_MS = {
  HEALTH: 5_000,
  METADATA: 10_000,
  STANDARD: 15_000,
  SEARCH: 30_000,
  // AI execution may legitimately exceed one minute for tool use, retrieval,
  // and long-context generation. Keep connection setup separate from the
  // execution/idle budget so a slow model is not reported as a dead backend.
  STREAM_CONNECT: 60_000,
  STREAM_IDLE: 240_000,
  SSE_HEARTBEAT_INTERVAL: 20_000,
  CHAT_SYNC: 240_000,
  INGEST_DEADLINE: 240_000,
  INGEST_POLL_INTERVAL: 500,
  DEFAULT: 240_000,
} as const;

export const AI_CONTEXT_CHAR_LIMITS = {
  DOCUMENT_STRUCTURE: 10_000,
  FILE_CONTENT: 100_000,
  SELECTION: 20_000,
  CURSOR_CONTEXT: 10_000,
  CONTEXT_BEFORE: 15_000,
  CONTEXT_AFTER: 15_000,
  CURRENT_SECTION: 1_000,
  CURRENT_ENVIRONMENT: 500,
  DOCUMENT_STRUCTURE_SUMMARY: 10_000,
} as const;

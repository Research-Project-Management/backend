import type { AiChat, AiMessage, MessageRole } from '@prisma/client';
import type { AIResponse } from '../../engine/types/engine.type';

export type ChatWithMessages = AiChat & {
  messages: AiMessage[];
  space?: { projectId: string | null; type: 'personal' | 'project' } | null;
  _count?: { messages: number };
};

export interface FormattedChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  sources?: unknown;
  attachments?: unknown;
  widgets?: unknown;
  response?: unknown;
  createdAt: string;
}

export interface FormattedChatSession {
  id: string;
  title: string;
  spaceId: string;
  spaceType: 'personal' | 'project';
  projectId: string | null;
  pageId: string | null;
  messageCount: number;
  lastMessage: string;
  documentIds: string[];
  createdAt: string;
  updatedAt: string;
  messages: FormattedChatMessage[];
}

export interface ExecuteChatResult {
  role: 'assistant';
  response?: AIResponse;
  chatId: string;
  title: string;
  trace_id: string;
}

export interface ResumeChatResult {
  response: AIResponse;
  trace_id: string;
}

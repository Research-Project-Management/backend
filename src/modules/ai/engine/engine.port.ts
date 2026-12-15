import type { FastifyReply } from 'fastify';
import type { AiHealthStatus } from '../ai.type';
import type {
  EngineAgentInfo,
  EngineAgentPresetInfo,
  EngineChatRequest,
  EngineChatResponse,
  EngineDeleteResponse,
  EngineIngestInput,
  EngineIngestResponse,
  EngineKnowledgeSearchHit,
  EngineKnowledgeSearchInput,
  EngineMcpDeleteResponse,
  EngineMcpServerListResponse,
  EngineMcpServerStatus,
  EngineMcpUpsertInput,
  EngineMemoryClearResponse,
  EngineMemoryDeleteResponse,
  EngineMemoryEntry,
  EngineMemoryListResponse,
  EngineModelCallRecord,
  EngineModelInfo,
  EngineResumeRequest,
  EngineRunAcceptedResponse,
  EngineSkillSummaryInfo,
  EngineSlashCommandInfo,
  EngineThreadCheckpointsResponse,
  EngineThreadRewindResponse,
  EngineThreadStateResponse,
  EngineTimelineDigestInput,
  EngineTimelineDigestResponse,
  EngineTurnRevertResponse,
  StreamOptions,
} from './types/engine.type';

export interface IAiEnginePort {
  health(): Promise<AiHealthStatus>;
  listAgents(): Promise<EngineAgentInfo[]>;
  listModels(): Promise<EngineModelInfo[]>;
  chatSync(request: EngineChatRequest): Promise<EngineChatResponse>;
  chatStream(
    request: EngineChatRequest,
    reply: FastifyReply,
    options?: StreamOptions,
  ): Promise<void>;
  resumeSync(request: EngineResumeRequest): Promise<EngineChatResponse>;
  resumeStream(
    request: EngineResumeRequest,
    reply: FastifyReply,
    options?: StreamOptions,
  ): Promise<void>;
  followStream(
    spaceId: string,
    chatId: string,
    reply: FastifyReply,
    options?: { afterSeq?: number; lastEventId?: string },
  ): Promise<void>;
  getThreadState(
    spaceId: string,
    chatId: string,
  ): Promise<EngineThreadStateResponse>;
  cancelThread(spaceId: string, chatId: string): Promise<void>;
  revertTurn(
    traceId: string,
    spaceId: string,
    authToken?: string,
    entityIds?: string[],
  ): Promise<EngineTurnRevertResponse>;
  listThreadCheckpoints(
    chatId: string,
    spaceId: string,
    limit?: number,
  ): Promise<EngineThreadCheckpointsResponse>;
  rewindThread(
    chatId: string,
    spaceId: string,
    checkpointId: string,
    authToken?: string,
    revertTraceIds?: string[],
  ): Promise<EngineThreadRewindResponse>;
  deleteThread(spaceId: string, chatId: string): Promise<EngineDeleteResponse>;
  deleteSpaceThreads(spaceId: string): Promise<EngineDeleteResponse>;
  ingestDocument(input: EngineIngestInput): Promise<EngineIngestResponse>;
  searchKnowledge(
    input: EngineKnowledgeSearchInput,
  ): Promise<EngineKnowledgeSearchHit[]>;
  deleteKnowledgeSource(
    spaceId: string,
    sourceType: string,
    sourceId: string,
  ): Promise<EngineDeleteResponse>;
  deleteSpaceKnowledge(spaceId: string): Promise<EngineDeleteResponse>;
  upsertTimelineDigest(
    input: EngineTimelineDigestInput,
  ): Promise<EngineTimelineDigestResponse>;
  startRun(
    chatId: string,
    request: EngineChatRequest,
    idempotencyKey?: string,
  ): Promise<EngineRunAcceptedResponse>;
  resumeRun(
    chatId: string,
    request: EngineResumeRequest,
    idempotencyKey?: string,
  ): Promise<EngineRunAcceptedResponse>;
  listSpaceMemory(spaceId: string): Promise<EngineMemoryListResponse>;
  upsertSpaceMemory(
    spaceId: string,
    key: string,
    value: string,
  ): Promise<EngineMemoryEntry>;
  deleteSpaceMemory(
    spaceId: string,
    key: string,
  ): Promise<EngineMemoryDeleteResponse>;
  clearSpaceMemory(spaceId: string): Promise<EngineMemoryClearResponse>;
  getTraceAudit(
    spaceId: string,
    traceId: string,
  ): Promise<EngineModelCallRecord[]>;
  listCommands(): Promise<EngineSlashCommandInfo[]>;
  listPresets(): Promise<EngineAgentPresetInfo[]>;
  listSkills(): Promise<{ skills: EngineSkillSummaryInfo[]; digest: string }>;
  listMcpServers(spaceId: string): Promise<EngineMcpServerListResponse>;
  upsertMcpServer(
    spaceId: string,
    slug: string,
    input: EngineMcpUpsertInput,
  ): Promise<EngineMcpServerStatus>;
  refreshMcpServer(
    spaceId: string,
    slug: string,
  ): Promise<EngineMcpServerStatus>;
  deleteMcpServer(
    spaceId: string,
    slug: string,
  ): Promise<EngineMcpDeleteResponse>;
}

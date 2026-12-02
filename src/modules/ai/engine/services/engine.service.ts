import { Injectable } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { getErrorMessage, tryCatch } from '@/core';
import { AI_ENGINE_TIMEOUTS_MS } from '../../ai.constant';
import type { AiHealthStatus } from '../../ai.type';
import {
  mapArtifactsToWidgets,
  mapCitationToSourceItem,
  normalizeRawCitations,
} from '../domain/stream.mapper';
import type { IAiEnginePort } from '../engine.port';
import type {
  EngineAgentInfo,
  EngineAgentPresetInfo,
  EngineChatRequest,
  EngineChatResponse,
  EngineDeleteResponse,
  EngineIngestInput,
  EngineIngestJobResponse,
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
} from '../types/engine.type';
import { EngineHttpService } from './http.service';
import { EngineStreamService } from './stream.service';

@Injectable()
export class EngineService implements IAiEnginePort {
  constructor(
    private readonly http: EngineHttpService,
    private readonly streamService: EngineStreamService,
  ) {}

  async health(): Promise<AiHealthStatus> {
    const res = await tryCatch(
      this.http.requestJson<Record<string, unknown>>('/health', {
        method: 'GET',
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.HEALTH,
        skipCircuitBreaker: true,
      }),
    );

    if (res.ok) {
      const upstreamStatus = res.value.status;
      return {
        status: upstreamStatus === 'ok' ? 'ok' : 'degraded',
        service: 'flux-ai',
        upstream: res.value,
        timestamp: new Date().toISOString(),
      };
    }

    return {
      status: 'degraded',
      service: 'flux-ai',
      upstream: 'unreachable',
      error: getErrorMessage(res.error),
      timestamp: new Date().toISOString(),
    };
  }

  async listAgents(): Promise<EngineAgentInfo[]> {
    const res = await this.http.requestJson<{ agents?: EngineAgentInfo[] }>(
      '/agents',
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
    return Array.isArray(res.agents) ? res.agents : [];
  }

  async listModels(): Promise<EngineModelInfo[]> {
    const res = await this.http.requestJson<{ models?: EngineModelInfo[] }>(
      '/models',
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
    return Array.isArray(res.models) ? res.models : [];
  }

  private extractUserId(
    context?: Record<string, unknown>,
  ): string | undefined {
    const raw = context?.user_id;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  }

  async chatSync(request: EngineChatRequest): Promise<EngineChatResponse> {
    const { trace_id, delegation_token, ...payload } = request;
    const raw = await this.http.requestJson<Record<string, unknown>>(
      '/chat/sync',
      {
        method: 'POST',
        body: payload,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.CHAT_SYNC,
        traceId: trace_id,
        delegationToken: delegation_token,
        userId: this.extractUserId(payload.context),
      },
    );
    return this.normalizeChatResponse(raw);
  }

  async chatStream(
    request: EngineChatRequest,
    reply: FastifyReply,
    options?: StreamOptions,
  ): Promise<void> {
    const { trace_id, delegation_token, ...payload } = request;
    await this.streamService.pipeStream({
      path: '/chat',
      body: payload,
      reply,
      traceId: trace_id,
      delegationToken: delegation_token,
      userId: this.extractUserId(payload.context),
      options,
    });
  }

  async followStream(
    spaceId: string,
    chatId: string,
    reply: FastifyReply,
    options?: { afterSeq?: number; lastEventId?: string },
  ): Promise<void> {
    const query = new URLSearchParams({
      space_id: spaceId,
      ...(options?.afterSeq && options.afterSeq > 0
        ? { after_seq: String(options.afterSeq) }
        : {}),
    });
    await this.streamService.pipeStream({
      path: `/threads/${encodeURIComponent(chatId)}/events?${query.toString()}`,
      method: 'GET',
      extraHeaders: options?.lastEventId
        ? { 'Last-Event-ID': options.lastEventId }
        : undefined,
      reply,
    });
  }

  async getThreadState(
    spaceId: string,
    chatId: string,
  ): Promise<EngineThreadStateResponse> {
    const query = new URLSearchParams({ space_id: spaceId });
    return this.http.requestJson<EngineThreadStateResponse>(
      `/threads/${encodeURIComponent(chatId)}/state?${query.toString()}`,
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async startRun(
    chatId: string,
    request: EngineChatRequest,
    idempotencyKey?: string,
  ): Promise<EngineRunAcceptedResponse> {
    const { trace_id, delegation_token, ...payload } = request;
    return this.http.requestJson<EngineRunAcceptedResponse>(
      `/threads/${encodeURIComponent(chatId)}/runs`,
      {
        method: 'POST',
        body: payload,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.STREAM_CONNECT,
        traceId: trace_id,
        delegationToken: delegation_token,
        userId: this.extractUserId(payload.context),
        ...(idempotencyKey
          ? { extraHeaders: { 'Idempotency-Key': idempotencyKey } }
          : {}),
      },
    );
  }

  async resumeRun(
    chatId: string,
    request: EngineResumeRequest,
    idempotencyKey?: string,
  ): Promise<EngineRunAcceptedResponse> {
    const { trace_id, delegation_token, ...payload } = request;
    return this.http.requestJson<EngineRunAcceptedResponse>(
      `/threads/${encodeURIComponent(chatId)}/runs/resume`,
      {
        method: 'POST',
        body: payload,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.STREAM_CONNECT,
        traceId: trace_id,
        delegationToken: delegation_token,
        userId: this.extractUserId(payload.context),
        ...(idempotencyKey
          ? { extraHeaders: { 'Idempotency-Key': idempotencyKey } }
          : {}),
      },
    );
  }

  async listSpaceMemory(spaceId: string): Promise<EngineMemoryListResponse> {
    return this.http.requestJson<EngineMemoryListResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/memory`,
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async upsertSpaceMemory(
    spaceId: string,
    key: string,
    value: string,
  ): Promise<EngineMemoryEntry> {
    return this.http.requestJson<EngineMemoryEntry>(
      `/spaces/${encodeURIComponent(spaceId)}/memory/${encodeURIComponent(key)}`,
      {
        method: 'PUT',
        body: { value },
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
      },
    );
  }

  async deleteSpaceMemory(
    spaceId: string,
    key: string,
  ): Promise<EngineMemoryDeleteResponse> {
    return this.http.requestJson<EngineMemoryDeleteResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/memory/${encodeURIComponent(key)}`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async clearSpaceMemory(spaceId: string): Promise<EngineMemoryClearResponse> {
    return this.http.requestJson<EngineMemoryClearResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/memory`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async getTraceAudit(
    spaceId: string,
    traceId: string,
  ): Promise<EngineModelCallRecord[]> {
    return this.http.requestJson<EngineModelCallRecord[]>(
      `/spaces/${encodeURIComponent(spaceId)}/traces/${encodeURIComponent(traceId)}/audit`,
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async listCommands(): Promise<EngineSlashCommandInfo[]> {
    const res = await this.http.requestJson<{
      commands?: EngineSlashCommandInfo[];
    }>('/commands', {
      method: 'GET',
      timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
    });
    return Array.isArray(res.commands) ? res.commands : [];
  }

  async listPresets(): Promise<EngineAgentPresetInfo[]> {
    const res = await this.http.requestJson<{
      presets?: EngineAgentPresetInfo[];
    }>('/presets', {
      method: 'GET',
      timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
    });
    return Array.isArray(res.presets) ? res.presets : [];
  }

  async listSkills(): Promise<{
    skills: EngineSkillSummaryInfo[];
    digest: string;
  }> {
    const res = await this.http.requestJson<{
      skills?: EngineSkillSummaryInfo[];
      digest?: string;
    }>('/skills', {
      method: 'GET',
      timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
    });
    return {
      skills: Array.isArray(res.skills) ? res.skills : [],
      digest: typeof res.digest === 'string' ? res.digest : '',
    };
  }

  async listMcpServers(spaceId: string): Promise<EngineMcpServerListResponse> {
    return this.http.requestJson<EngineMcpServerListResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/mcp`,
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async upsertMcpServer(
    spaceId: string,
    slug: string,
    input: EngineMcpUpsertInput,
  ): Promise<EngineMcpServerStatus> {
    return this.http.requestJson<EngineMcpServerStatus>(
      `/spaces/${encodeURIComponent(spaceId)}/mcp/${encodeURIComponent(slug)}`,
      {
        method: 'PUT',
        body: input,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
      },
    );
  }

  async deleteMcpServer(
    spaceId: string,
    slug: string,
  ): Promise<EngineMcpDeleteResponse> {
    return this.http.requestJson<EngineMcpDeleteResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/mcp/${encodeURIComponent(slug)}`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async resumeSync(request: EngineResumeRequest): Promise<EngineChatResponse> {
    const { trace_id, delegation_token, ...payload } = request;
    const raw = await this.http.requestJson<Record<string, unknown>>(
      '/chat/resume/sync',
      {
        method: 'POST',
        body: payload,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.CHAT_SYNC,
        traceId: trace_id,
        delegationToken: delegation_token,
        userId: this.extractUserId(payload.context),
      },
    );
    return this.normalizeChatResponse(raw);
  }

  async resumeStream(
    request: EngineResumeRequest,
    reply: FastifyReply,
    options?: StreamOptions,
  ): Promise<void> {
    const { trace_id, delegation_token, ...payload } = request;
    await this.streamService.pipeStream({
      path: '/chat/resume',
      body: payload,
      reply,
      traceId: trace_id,
      delegationToken: delegation_token,
      userId: this.extractUserId(payload.context),
      options,
    });
  }

  async cancelThread(spaceId: string, chatId: string): Promise<void> {
    const qs = new URLSearchParams({ space_id: spaceId }).toString();
    await this.http.requestJson<Record<string, unknown>>(
      `/threads/${encodeURIComponent(chatId)}/cancel?${qs}`,
      { method: 'POST', timeoutMs: AI_ENGINE_TIMEOUTS_MS.HEALTH },
    );
  }

  async revertTurn(
    traceId: string,
    spaceId: string,
    authToken?: string,
    entityIds?: string[],
  ): Promise<EngineTurnRevertResponse> {
    const qs = new URLSearchParams({ space_id: spaceId }).toString();
    return this.http.requestJson<EngineTurnRevertResponse>(
      `/turns/${encodeURIComponent(traceId)}/revert?${qs}`,
      {
        method: 'POST',
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.SEARCH,
        delegationToken: authToken,
        ...(entityIds?.length ? { body: { entity_ids: entityIds } } : {}),
      },
    );
  }

  async listThreadCheckpoints(
    chatId: string,
    spaceId: string,
    limit?: number,
  ): Promise<EngineThreadCheckpointsResponse> {
    const params = new URLSearchParams({ space_id: spaceId });
    if (limit !== undefined) {
      params.set('limit', String(limit));
    }
    return this.http.requestJson<EngineThreadCheckpointsResponse>(
      `/threads/${encodeURIComponent(chatId)}/checkpoints?${params.toString()}`,
      { method: 'GET', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async rewindThread(
    chatId: string,
    spaceId: string,
    checkpointId: string,
    authToken?: string,
    revertTraceIds?: string[],
  ): Promise<EngineThreadRewindResponse> {
    const qs = new URLSearchParams({ space_id: spaceId }).toString();
    return this.http.requestJson<EngineThreadRewindResponse>(
      `/threads/${encodeURIComponent(chatId)}/rewind?${qs}`,
      {
        method: 'POST',
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.SEARCH,
        delegationToken: authToken,
        body: {
          checkpoint_id: checkpointId,
          ...(revertTraceIds?.length
            ? { revert_trace_ids: revertTraceIds }
            : {}),
        },
      },
    );
  }

  async deleteThread(
    spaceId: string,
    chatId: string,
  ): Promise<EngineDeleteResponse> {
    const qs = new URLSearchParams({ space_id: spaceId }).toString();
    return this.http.requestJson<EngineDeleteResponse>(
      `/threads/${encodeURIComponent(chatId)}?${qs}`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  async deleteSpaceThreads(spaceId: string): Promise<EngineDeleteResponse> {
    return this.http.requestJson<EngineDeleteResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/threads`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA },
    );
  }

  private async enqueueKnowledgeIngest(
    input: EngineIngestInput,
  ): Promise<EngineIngestJobResponse> {
    const formData = new FormData();
    const blob = new Blob([new Uint8Array(input.fileBuffer)], {
      type: input.mimeType || 'application/octet-stream',
    });
    formData.append('file', blob, input.filename);
    formData.append('space_id', input.spaceId);
    formData.append('source_type', input.sourceType);
    formData.append('source_id', input.sourceId);
    if (input.title) formData.append('title', input.title);
    if (input.url) formData.append('url', input.url);
    formData.append('metadata_json', JSON.stringify(input.metadata ?? {}));

    return this.http.requestJson<EngineIngestJobResponse>('/knowledge/ingest', {
      method: 'POST',
      body: formData,
      timeoutMs: AI_ENGINE_TIMEOUTS_MS.SEARCH,
    });
  }

  private async getKnowledgeJob(
    jobId: string,
  ): Promise<EngineIngestJobResponse> {
    return this.http.requestJson<EngineIngestJobResponse>(
      `/knowledge/jobs/${encodeURIComponent(jobId)}`,
      {
        method: 'GET',
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.METADATA,
      },
    );
  }

  async ingestDocument(
    input: EngineIngestInput,
  ): Promise<EngineIngestResponse> {
    let current = await this.enqueueKnowledgeIngest(input);
    const deadline = Date.now() + AI_ENGINE_TIMEOUTS_MS.INGEST_DEADLINE;

    while (current.status === 'queued' || current.status === 'running') {
      if (Date.now() >= deadline) {
        throw new Error(`AI ingestion job ${current.job_id} timed out`);
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, AI_ENGINE_TIMEOUTS_MS.INGEST_POLL_INTERVAL),
      );
      current = await this.getKnowledgeJob(current.job_id);
    }

    if (current.status === 'failed') {
      throw new Error(
        current.error || `AI ingestion job ${current.job_id} failed`,
      );
    }

    return {
      space_id: current.space_id,
      source_type: current.source_type,
      source_id: current.source_id,
      title: current.title,
      pages_parsed: current.pages_parsed,
      chunks_indexed: current.chunks_indexed,
    };
  }

  async searchKnowledge(
    input: EngineKnowledgeSearchInput,
  ): Promise<EngineKnowledgeSearchHit[]> {
    const res = await this.http.requestJson<{
      hits?: EngineKnowledgeSearchHit[];
    }>('/knowledge/search', {
      method: 'POST',
      body: input,
      timeoutMs: AI_ENGINE_TIMEOUTS_MS.SEARCH,
    });
    return Array.isArray(res.hits) ? res.hits : [];
  }

  async deleteKnowledgeSource(
    spaceId: string,
    sourceType: string,
    sourceId: string,
  ): Promise<EngineDeleteResponse> {
    const qs = new URLSearchParams({ space_id: spaceId }).toString();
    return this.http.requestJson<EngineDeleteResponse>(
      `/knowledge/${encodeURIComponent(sourceType)}/${encodeURIComponent(sourceId)}?${qs}`,
      { method: 'DELETE', timeoutMs: AI_ENGINE_TIMEOUTS_MS.STANDARD },
    );
  }

  async upsertTimelineDigest(
    input: EngineTimelineDigestInput,
  ): Promise<EngineTimelineDigestResponse> {
    return this.http.requestJson<EngineTimelineDigestResponse>(
      '/knowledge/timeline-digest',
      {
        method: 'POST',
        body: input,
        timeoutMs: AI_ENGINE_TIMEOUTS_MS.INGEST_DEADLINE,
      },
    );
  }

  private normalizeChatResponse(
    raw: Record<string, unknown>,
  ): EngineChatResponse {
    const citations = normalizeRawCitations(raw.citations);
    const sources = citations.map(mapCitationToSourceItem);
    const artifacts =
      raw.artifacts &&
      typeof raw.artifacts === 'object' &&
      !Array.isArray(raw.artifacts)
        ? (raw.artifacts as Record<string, unknown>)
        : undefined;
    const widgets = mapArtifactsToWidgets(artifacts);
    return {
      content: typeof raw.content === 'string' ? raw.content : '',
      route: typeof raw.route === 'string' ? raw.route : 'direct',
      status: raw.status === 'interrupted' ? 'interrupted' : 'completed',
      citations,
      sources,
      ...(artifacts ? { artifacts } : {}),
      ...(widgets.length > 0 ? { widgets } : {}),
      interrupts: Array.isArray(raw.interrupts) ? raw.interrupts : [],
      usage:
        raw.usage && typeof raw.usage === 'object'
          ? (raw.usage as Record<string, unknown>)
          : {},
      stateless: typeof raw.stateless === 'boolean' ? raw.stateless : undefined,
      trace_id: typeof raw.trace_id === 'string' ? raw.trace_id : '',
    };
  }
}

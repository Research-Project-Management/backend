import { Injectable } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { getErrorMessage, tryCatch } from '@/core';
import { AI_ENGINE_TIMEOUTS_MS } from '../../ai.constant';
import type { AiHealthStatus } from '../../ai.type';
import { normalizeEngineChatResponse } from '../domain/stream.mapper';
import type { IAiEnginePort } from '../engine.port';
import type {
  EngineAgentInfo,
  EngineChatRequest,
  EngineChatResponse,
  EngineDeleteResponse,
  EngineIngestInput,
  EngineIngestJobResponse,
  EngineIngestResponse,
  EngineKnowledgeSearchHit,
  EngineKnowledgeSearchInput,
  EngineModelCallRecord,
  EngineModelInfo,
  EngineResumeRequest,
  EngineRunAcceptedResponse,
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
    const [readiness, internalProbe] = await Promise.all([
      tryCatch(
        this.http.requestJson<Record<string, unknown>>('/health/ready', {
          method: 'GET',
          timeoutMs: AI_ENGINE_TIMEOUTS_MS.HEALTH,
          skipCircuitBreaker: true,
        }),
      ),
      // /health/ready is intentionally public. The internal probe verifies
      // the BE -> AI trust seam as well, so a mismatched X-Internal-Key cannot
      // be reported as a healthy AI connection.
      tryCatch(
        this.http.requestJson<Record<string, unknown>>('/health/resilience', {
          method: 'GET',
          timeoutMs: AI_ENGINE_TIMEOUTS_MS.HEALTH,
          skipCircuitBreaker: true,
        }),
      ),
    ]);

    if (readiness.ok && internalProbe.ok) {
      const upstreamStatus = readiness.value.status;
      return {
        status: upstreamStatus === 'ok' ? 'ok' : 'degraded',
        service: 'flux-ai',
        upstream: readiness.value,
        timestamp: new Date().toISOString(),
      };
    }

    return {
      status: 'degraded',
      service: 'flux-ai',
      upstream: readiness.ok ? readiness.value : 'unreachable',
      error: !readiness.ok
        ? getErrorMessage(readiness.error)
        : getErrorMessage(internalProbe.error),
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

  private extractUserId(context?: Record<string, unknown>): string | undefined {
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
    return normalizeEngineChatResponse(raw);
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
    return normalizeEngineChatResponse(raw);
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

  async deleteSpaceKnowledge(spaceId: string): Promise<EngineDeleteResponse> {
    return this.http.requestJson<EngineDeleteResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/knowledge`,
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
}

import { Injectable, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { getErrorMessage, isOriginAllowed } from '@/core';
import { AI_ENGINE_TIMEOUTS_MS } from '../../ai.constant';
import {
  encodeSseEvent,
  mapCitationToSourceItem,
  SseFrameParser,
  translateEngineSseFrame,
} from '../domain/stream.mapper';
import {
  EngineCitation,
  FrontendResponseWidget,
  StreamCompletionResult,
  StreamOptions,
  TranslatedSseFrame,
} from '../types/engine.type';
import { EngineHttpService } from './http.service';

interface PipeStreamParams {
  path: string;
  method?: 'POST' | 'GET';
  body?: unknown;
  extraHeaders?: Record<string, string>;
  reply: FastifyReply;
  traceId?: string;
  delegationToken?: string;
  userId?: string;
  options?: StreamOptions;
}

@Injectable()
export class EngineStreamService {
  private readonly logger = new Logger(EngineStreamService.name);

  constructor(private readonly http: EngineHttpService) {}

  async pipeStream(params: PipeStreamParams): Promise<void> {
    const { reply, options } = params;
    const isFollowOnly = params.method === 'GET';
    reply.hijack();
    const rawRes = reply.raw;
    const originHeader = reply.request?.headers?.origin;
    const origin = typeof originHeader === 'string' ? originHeader : '';

    const sseHeaders = this.buildSseHeaders(reply, origin);
    let headersSent = false;
    const ensureSseHeaders = () => {
      if (headersSent) return;
      headersSent = true;
      rawRes.writeHead(200, sseHeaders);
      if (rawRes.socket) {
        rawRes.socket.setNoDelay(true);
        rawRes.socket.setTimeout(0);
      }
    };

    if (!isFollowOnly) {
      ensureSseHeaders();
      if (options?.initialFrames) {
        for (const frame of options.initialFrames) {
          if (!rawRes.writableEnded) {
            rawRes.write(frame);
          }
        }
      }
    }

    const abortController = new AbortController();
    let streamCompleted = false;
    let clientDisconnected = false;

    rawRes.on('close', () => {
      if (!streamCompleted) {
        clientDisconnected = true;
        // Detach follow-only readers immediately, but keep stateful POST runs draining
        // so background execution and DB persistence complete cleanly across browser F5.
        if (isFollowOnly) {
          abortController.abort();
        }
      }
    });

    let upstreamResponse: Response;
    try {
      upstreamResponse = isFollowOnly
        ? await this.http.openGetStream(
            params.path,
            abortController.signal,
            params.traceId,
            params.extraHeaders,
          )
        : await this.http.openStream(
            params.path,
            params.body,
            abortController.signal,
            params.traceId,
            params.delegationToken,
            undefined,
            params.userId,
          );
    } catch (err: unknown) {
      if (!clientDisconnected && !rawRes.writableEnded) {
        ensureSseHeaders();
        const message = getErrorMessage(err);
        this.logger.warn(`SSE upstream connection error: ${message}`);
        rawRes.write(encodeSseEvent({ type: 'error', message }));
        rawRes.write(encodeSseEvent({ type: 'done' }));
        rawRes.end();
      }
      return;
    }

    if (isFollowOnly && upstreamResponse.status === 204) {
      streamCompleted = true;
      if (!rawRes.writableEnded) {
        rawRes.writeHead(204, {
          ...(sseHeaders['Access-Control-Allow-Origin']
            ? {
                'Access-Control-Allow-Origin':
                  sseHeaders['Access-Control-Allow-Origin'],
                'Access-Control-Allow-Credentials': 'true',
              }
            : {}),
        });
        rawRes.end();
      }
      return;
    }

    ensureSseHeaders();

    if (!upstreamResponse.body) {
      streamCompleted = true;
      await this.invokeOnComplete(options, {
        content: '',
        route: 'direct',
        citations: [],
        sources: [],
        artifacts: {},
        widgets: [],
        interrupts: [],
        cancelled: false,
      });
      if (!rawRes.writableEnded) {
        rawRes.write(encodeSseEvent({ type: 'done' }));
        rawRes.end();
      }
      return;
    }

    const parser = new SseFrameParser();
    let accumulatedText = '';
    let resolvedRoute = 'direct';
    let finalCitations: EngineCitation[] = [];
    let finalArtifacts: Record<string, unknown> = {};
    let finalWidgets: FrontendResponseWidget[] = [];
    let finalInterrupts: unknown[] = [];
    let sawTerminalFrame = false;
    let cancelled = false;
    let finalized = false;

    const applyTranslatedFrame = (translated: TranslatedSseFrame) => {
      if (translated.deltaText) {
        accumulatedText += translated.deltaText;
      }
      if (translated.route) {
        resolvedRoute = translated.route;
      }
      if (translated.citations) {
        finalCitations = translated.citations;
      }
      if (translated.artifacts) {
        finalArtifacts = translated.artifacts;
      }
      if (translated.widgets) {
        finalWidgets = translated.widgets;
      }
      if (translated.interrupts) {
        finalInterrupts = translated.interrupts;
      }
      if (translated.cancelled) {
        cancelled = true;
      }
      if (translated.finished) {
        sawTerminalFrame = true;
      }
      for (const frame of translated.clientFrames) {
        if (!clientDisconnected && !rawRes.writableEnded) {
          rawRes.write(frame);
        }
      }
    };

    const nodeStream = Readable.fromWeb(
      upstreamResponse.body as unknown as NodeReadableStream,
    );

    const heartbeatTimer = setInterval(() => {
      if (!finalized && !clientDisconnected && !rawRes.writableEnded) {
        rawRes.write(': ping\n\n');
      }
    }, AI_ENGINE_TIMEOUTS_MS.SSE_HEARTBEAT_INTERVAL);
    heartbeatTimer.unref?.();

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const resetIdleTimer = () => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        if (!finalized) {
          abortController.abort(new Error('Upstream AI stream idle timeout'));
          nodeStream.destroy(new Error('Upstream AI stream idle timeout'));
        }
      }, AI_ENGINE_TIMEOUTS_MS.STREAM_IDLE);
      idleTimer.unref?.();
    };
    resetIdleTimer();

    await new Promise<void>((resolve) => {
      const finishStream = async () => {
        if (finalized) return;
        finalized = true;
        streamCompleted = true;
        clearInterval(heartbeatTimer);
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }

        for (const frame of parser.flush()) {
          applyTranslatedFrame(
            translateEngineSseFrame(frame.event, frame.data),
          );
        }

        if (!sawTerminalFrame && !clientDisconnected && !rawRes.writableEnded) {
          rawRes.write(encodeSseEvent({ type: 'done' }));
        }

        const sources = finalCitations.map(mapCitationToSourceItem);
        await this.invokeOnComplete(options, {
          content: accumulatedText,
          route: resolvedRoute,
          citations: finalCitations,
          sources,
          artifacts: finalArtifacts,
          widgets: finalWidgets,
          interrupts: finalInterrupts,
          cancelled,
        });

        if (!rawRes.writableEnded) {
          rawRes.end();
        }
        resolve();
      };

      nodeStream.on('data', (chunk: Buffer | string) => {
        resetIdleTimer();
        const buffer =
          typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        for (const frame of parser.feed(buffer)) {
          applyTranslatedFrame(
            translateEngineSseFrame(frame.event, frame.data),
          );
        }
      });

      nodeStream.on('end', () => {
        void finishStream();
      });

      nodeStream.on('close', () => {
        void finishStream();
      });

      nodeStream.on('error', (err: Error) => {
        if (!clientDisconnected) {
          this.logger.warn(`Upstream SSE read error: ${err.message}`);
          if (!rawRes.writableEnded) {
            rawRes.write(encodeSseEvent({ type: 'error', message: err.message }));
          }
        }
        void finishStream();
      });

      rawRes.once('close', () => {
        if (!finalized && isFollowOnly) {
          nodeStream.destroy();
        }
      });
    });
  }

  private async invokeOnComplete(
    options: StreamOptions | undefined,
    result: StreamCompletionResult,
  ): Promise<void> {
    if (!options?.onComplete) return;
    try {
      await options.onComplete(result);
    } catch (err: unknown) {
      this.logger.warn(
        `Stream onComplete callback failed: ${getErrorMessage(err)}`,
      );
    }
  }

  private buildSseHeaders(
    reply: FastifyReply,
    origin: string,
  ): Record<string, string | string[]> {
    const existing = reply.getHeaders ? reply.getHeaders() : {};
    const headers: Record<string, string | string[]> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    };

    const forbiddenHopByHop = new Set([
      'connection',
      'keep-alive',
      'transfer-encoding',
      'upgrade',
      'proxy-connection',
    ]);

    for (const [key, value] of Object.entries(existing)) {
      if (forbiddenHopByHop.has(key.toLowerCase())) {
        continue;
      }
      if (typeof value === 'string' || Array.isArray(value)) {
        headers[key] = value;
      } else if (typeof value === 'number') {
        headers[key] = String(value);
      }
    }

    if (origin && isOriginAllowed(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers.Vary = 'Origin';
      headers['Access-Control-Expose-Headers'] =
        'Content-Type, Content-Length, X-Accel-Buffering';
    }

    return headers;
  }
}

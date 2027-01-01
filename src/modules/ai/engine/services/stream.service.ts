import { Injectable, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Readable } from 'node:stream';
import { getErrorMessage, isOriginAllowed } from '@/core';
import { AI_ENGINE_TIMEOUTS_MS } from '../../ai.constant';
import { StreamResultAccumulator } from '../domain/stream.accumulator';
import {
  encodeSseEvent,
  sanitizeClientErrorMessage,
  SseFrameParser,
  translateEngineSseFrame,
} from '../domain/stream.mapper';
import {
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
    let streamCompleted = false;
    let clientDisconnected = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    const ensureSseHeaders = () => {
      if (headersSent) return;
      headersSent = true;
      rawRes.writeHead(200, sseHeaders);
      if (rawRes.socket) {
        rawRes.socket.setNoDelay(true);
        rawRes.socket.setTimeout(0);
      }
    };
    const startHeartbeat = () => {
      heartbeatTimer ??= setInterval(() => {
        if (!streamCompleted && !clientDisconnected && !rawRes.writableEnded) {
          rawRes.write(': ping\n\n');
        }
      }, AI_ENGINE_TIMEOUTS_MS.SSE_HEARTBEAT_INTERVAL);
      heartbeatTimer.unref?.();
    };
    const stopHeartbeat = () => {
      if (heartbeatTimer !== undefined) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
    };

    if (!isFollowOnly) {
      ensureSseHeaders();
      // Keep the connection alive while AI prepares retrieval context before
      // its StreamingResponse becomes available.
      startHeartbeat();
      if (options?.initialFrames) {
        for (const frame of options.initialFrames) {
          if (!rawRes.writableEnded) {
            rawRes.write(frame);
          }
        }
      }
    }

    const abortController = new AbortController();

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
      stopHeartbeat();
      const rawMessage = getErrorMessage(err);
      this.logger.warn(`SSE upstream connection error: ${rawMessage}`);
      if (!clientDisconnected && !rawRes.writableEnded) {
        ensureSseHeaders();
        rawRes.write(
          encodeSseEvent({
            type: 'error',
            message: sanitizeClientErrorMessage(rawMessage),
          }),
        );
        rawRes.write(encodeSseEvent({ type: 'done' }));
        rawRes.end();
      }
      return;
    }

    if (isFollowOnly && upstreamResponse.status === 204) {
      streamCompleted = true;
      stopHeartbeat();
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
      stopHeartbeat();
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
    const accumulator = new StreamResultAccumulator();
    let finalized = false;
    let backpressured = false;

    const webBody = upstreamResponse.body;
    async function* iterateWebBody() {
      const reader = webBody.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) yield value;
        }
      } finally {
        reader.releaseLock();
      }
    }

    const nodeStream = Readable.from(iterateWebBody());

    const writeClientFrame = (frame: string) => {
      if (clientDisconnected || rawRes.writableEnded) {
        return;
      }
      const ok = rawRes.write(frame);
      if (ok === false && !backpressured) {
        backpressured = true;
        nodeStream.pause();
        rawRes.once('drain', () => {
          backpressured = false;
          if (!finalized && !clientDisconnected) {
            nodeStream.resume();
          }
        });
      }
    };

    const applyTranslatedFrame = (translated: TranslatedSseFrame) => {
      accumulator.apply(translated);
      for (const frame of translated.clientFrames) {
        writeClientFrame(frame);
      }
    };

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
        stopHeartbeat();
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }

        for (const frame of parser.flush()) {
          if (frame.event === 'run.error') {
            this.logger.warn(`Upstream AI run.error: ${frame.data}`);
          }
          applyTranslatedFrame(
            translateEngineSseFrame(frame.event, frame.data),
          );
        }

        if (
          !accumulator.hasTerminalFrame() &&
          !clientDisconnected &&
          !rawRes.writableEnded
        ) {
          rawRes.write(encodeSseEvent({ type: 'done' }));
        }

        await this.invokeOnComplete(options, accumulator.toCompletionResult());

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
          if (frame.event === 'run.error') {
            this.logger.warn(`Upstream AI run.error: ${frame.data}`);
          }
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
        this.logger.warn(`Upstream SSE read error: ${err.message}`);
        if (!clientDisconnected && !rawRes.writableEnded) {
          rawRes.write(
            encodeSseEvent({
              type: 'error',
              message: sanitizeClientErrorMessage(err.message),
            }),
          );
        }
        void finishStream();
      });

      rawRes.once('close', () => {
        if (!finalized) {
          if (isFollowOnly) {
            nodeStream.destroy();
          } else if (backpressured) {
            backpressured = false;
            nodeStream.resume();
          }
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

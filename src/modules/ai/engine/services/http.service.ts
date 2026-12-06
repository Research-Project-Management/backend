import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';
import { CircuitBreaker, getErrorMessage, tryCatch } from '@/core';
import { resolveServiceUrl } from '@/core/utils/public-urls';
import { AI_ENGINE_TIMEOUTS_MS } from '../../ai.constant';

@Injectable()
export class EngineHttpService {
  private readonly fluxUrl: string;
  private readonly internalApiKey: string;
  private readonly logger = new Logger(EngineHttpService.name);
  private readonly circuitBreaker = new CircuitBreaker({
    name: 'FluxAIEngine',
    failureThreshold: 3,
    cooldownMs: 20000,
  });

  constructor(private readonly configService: ConfigService) {
    this.fluxUrl = resolveServiceUrl(
      'FLUX_AI_URL',
      this.configService.get<string>('FLUX_AI_URL'),
      'http://127.0.0.1:18420',
    ).replace(/\/+$/, '');
    this.internalApiKey =
      (this.configService.get<string>('AI_INTERNAL_API_KEY')?.trim() ||
        this.configService.get<string>('INTERNAL_API_KEY')?.trim()) ??
      '';
  }

  getInternalHeaders(
    traceId?: string,
    delegationToken?: string,
    userId?: string,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'X-Trace-Id': traceId?.trim() || crypto.randomUUID(),
    };
    if (this.internalApiKey) {
      headers['X-Internal-Key'] = this.internalApiKey;
    }
    const cleanUserId = userId?.trim();
    if (cleanUserId) {
      headers['X-User-Id'] = cleanUserId;
    }
    const cleanToken = delegationToken?.trim();
    if (cleanToken) {
      headers.Authorization = cleanToken.toLowerCase().startsWith('bearer ')
        ? cleanToken
        : `Bearer ${cleanToken}`;
    }
    return headers;
  }

  async requestJson<T>(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
      body?: unknown;
      timeoutMs?: number;
      traceId?: string;
      delegationToken?: string;
      userId?: string;
      extraHeaders?: Record<string, string>;
      skipCircuitBreaker?: boolean;
    } = {},
  ): Promise<T> {
    const method = options.method ?? 'GET';
    const timeoutMs = options.timeoutMs ?? AI_ENGINE_TIMEOUTS_MS.DEFAULT;
    const headers: Record<string, string> = {
      ...this.getInternalHeaders(
        options.traceId,
        options.delegationToken,
        options.userId,
      ),
      ...(options.extraHeaders ?? {}),
    };
    let requestBody: BodyInit | undefined;

    if (options.body instanceof FormData) {
      requestBody = options.body;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(options.body);
    }

    const response = await this.executeFetch({
      path,
      method,
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(timeoutMs),
      skipCircuitBreaker: options.skipCircuitBreaker,
    });

    const jsonRes = await tryCatch(response.json());
    if (!jsonRes.ok) {
      throw new ServiceUnavailableException('Invalid JSON response from AI');
    }
    return jsonRes.value as T;
  }

  async openGetStream(
    path: string,
    signal: AbortSignal,
    traceId?: string,
    extraHeaders?: Record<string, string>,
    connectTimeoutMs: number = AI_ENGINE_TIMEOUTS_MS.STREAM_CONNECT,
  ): Promise<Response> {
    return this.openSseConnection({
      path,
      method: 'GET',
      headers: {
        ...this.getInternalHeaders(traceId),
        Accept: 'text/event-stream',
        ...(extraHeaders ?? {}),
      },
      signal,
      connectTimeoutMs,
    });
  }

  async openStream(
    path: string,
    body: unknown,
    signal: AbortSignal,
    traceId?: string,
    delegationToken?: string,
    connectTimeoutMs: number = AI_ENGINE_TIMEOUTS_MS.STREAM_CONNECT,
    userId?: string,
  ): Promise<Response> {
    return this.openSseConnection({
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...this.getInternalHeaders(traceId, delegationToken, userId),
      },
      body: JSON.stringify(body),
      signal,
      isStream: true,
      connectTimeoutMs,
    });
  }

  private async openSseConnection(params: {
    path: string;
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
    isStream?: boolean;
    connectTimeoutMs: number;
  }): Promise<Response> {
    const connectController = new AbortController();
    const connectTimer = setTimeout(() => {
      connectController.abort(new Error('AI stream connection timed out'));
    }, params.connectTimeoutMs);
    connectTimer.unref?.();

    const combinedSignal = AbortSignal.any([
      params.signal,
      connectController.signal,
    ]);
    try {
      return await this.executeFetch({
        path: params.path,
        method: params.method,
        headers: params.headers,
        body: params.body,
        signal: combinedSignal,
        isStream: params.isStream,
      });
    } finally {
      clearTimeout(connectTimer);
    }
  }

  private async executeFetch(params: {
    path: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    headers: Record<string, string>;
    body?: BodyInit;
    signal: AbortSignal;
    skipCircuitBreaker?: boolean;
    isStream?: boolean;
  }): Promise<Response> {
    const {
      path,
      method,
      headers,
      body,
      signal,
      skipCircuitBreaker,
      isStream,
    } = params;

    if (!skipCircuitBreaker && this.circuitBreaker.isOpen()) {
      throw new ServiceUnavailableException(
        'AI service is temporarily unavailable (circuit breaker is open)',
      );
    }

    const res = await tryCatch(
      fetch(`${this.fluxUrl}${path}`, {
        method,
        headers,
        body,
        signal,
      }),
    );

    if (!res.ok) {
      const message = getErrorMessage(res.error);
      if (!skipCircuitBreaker && !(isStream && signal.aborted)) {
        this.circuitBreaker.recordFailure(message);
      }
      if (!isStream) {
        this.logger.warn(`AI request failed [${method} ${path}]: ${message}`);
        throw new ServiceUnavailableException(
          `AI service unreachable: ${message}`,
        );
      }
      throw new ServiceUnavailableException(`AI stream failed: ${message}`);
    }

    const response = res.value;
    if (!response.ok) {
      const { detail, errorCode } = await this.extractErrorDetail(response);
      if (response.status >= 500) {
        const isTenantBulkhead =
          response.status === 503 &&
          (errorCode === 'space_concurrency_limit' ||
            errorCode === 'server_overloaded' ||
            detail.includes('space_concurrency_limit') ||
            detail.includes('server_overloaded'));
        if (!skipCircuitBreaker && !isTenantBulkhead) {
          this.circuitBreaker.recordFailure(detail);
        }
        const label = isStream ? 'AI stream' : 'AI service';
        throw new ServiceUnavailableException(
          `${label} upstream error (${response.status}): ${detail}`,
        );
      }
      throw this.mapClientError(response.status, detail);
    }

    if (!skipCircuitBreaker) {
      this.circuitBreaker.recordSuccess();
    }

    return response;
  }

  private async extractErrorDetail(
    response: Response,
  ): Promise<{ detail: string; errorCode?: string }> {
    const raw = await response.text().catch(() => '');
    if (!raw) return { detail: `HTTP ${response.status}` };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && 'detail' in parsed) {
        const detail = parsed.detail;
        if (typeof detail === 'string') {
          return { detail };
        }
        if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
          const rec = detail as Record<string, unknown>;
          const errorCode =
            typeof rec.error === 'string' && rec.error.trim()
              ? rec.error.trim()
              : undefined;
          if (typeof rec.message === 'string' && rec.message.trim()) {
            return { detail: rec.message.trim(), errorCode };
          }
          if (typeof rec.reason === 'string' && rec.reason.trim()) {
            return { detail: rec.reason.trim(), errorCode };
          }
          if (errorCode) {
            return { detail: errorCode, errorCode };
          }
        }
        return { detail: JSON.stringify(detail) };
      }
    } catch {
      // Plain text error body
    }
    return { detail: raw.slice(0, 400) };
  }

  private mapClientError(status: number, detail: string): HttpException {
    switch (status) {
      case 400:
        return new BadRequestException(detail);
      case 401:
        return new UnauthorizedException(detail);
      case 403:
        return new ForbiddenException(detail);
      case 404:
        return new NotFoundException(detail);
      case 409:
        return new ConflictException(detail);
      case 422:
        return new UnprocessableEntityException(detail);
      case 429:
        return new HttpException(detail, HttpStatus.TOO_MANY_REQUESTS);
      default:
        return new HttpException(detail, status);
    }
  }
}

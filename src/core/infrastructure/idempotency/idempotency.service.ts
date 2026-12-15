import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { RedisCacheService } from '../redis/cache.service';
import { Prisma } from '@prisma/client';
import {
  IdempotencyCheckResult,
  SaveIdempotencyResultInput,
} from '../../http/contracts/idempotency.type';

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);
  private readonly DEFAULT_TTL_SEC = 86_400; // 24 hours

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redisCache?: RedisCacheService,
  ) {}

  private readonly IN_PROGRESS_TTL_SEC = 300; // 5 minutes: stuck locks self-heal

  private getSpaceId(userId: string, projectId?: string): string {
    return projectId && projectId.trim().length > 0 ? projectId.trim() : userId;
  }

  /** Idempotency keys are namespaced per user so users never collide within a shared project space. */
  private getScopedKey(userId: string, idempotencyKey: string): string {
    return `${userId}:${idempotencyKey}`;
  }

  private getScopeKey(userId: string, projectId?: string): string {
    return projectId ? `proj:${projectId}` : `user:${userId}`;
  }

  private getRedisKey(
    idempotencyKey: string,
    userId: string,
    projectId?: string,
  ): string {
    const scopePrefix = this.getScopeKey(userId, projectId);
    return `flux:idemp:${scopePrefix}:user:${userId}:${idempotencyKey}`;
  }

  /**
   * Checks if an idempotency key is currently in-progress or completed
   */
  async checkKey(
    idempotencyKey: string,
    userId: string,
    projectId?: string,
    requestHash?: string,
  ): Promise<IdempotencyCheckResult> {
    // 1. Fast check via Redis
    const redisKey = this.getRedisKey(idempotencyKey, userId, projectId);
    if (this.redisCache) {
      try {
        const cached = await this.redisCache.get<{
          status: string;
          statusCode: number;
          responseBody: unknown;
          requestHash?: string;
        }>(redisKey);
        if (cached) {
          if (
            requestHash &&
            cached.requestHash &&
            cached.requestHash !== requestHash
          ) {
            throw new UnprocessableEntityException(
              'Idempotency key reused with different request payload',
            );
          }
          if (cached.status === 'in_progress') {
            return { isDuplicate: true, inProgress: true };
          }
          return {
            isDuplicate: true,
            inProgress: false,
            statusCode: cached.statusCode,
            responseBody: cached.responseBody,
          };
        }
      } catch (err: unknown) {
        if (
          err instanceof ConflictException ||
          err instanceof UnprocessableEntityException
        ) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis idempotency check error: ${msg}`);
      }
    }

    // 2. Check Database Record scoped by canonical spaceId + idempotencyKey
    const spaceId = this.getSpaceId(userId, projectId);
    const scopedKey = this.getScopedKey(userId, idempotencyKey);
    const record = await this.prisma.idempotencyRecord.findUnique({
      where: {
        spaceId_idempotencyKey: {
          spaceId,
          idempotencyKey: scopedKey,
        },
      },
    });

    if (record) {
      if (record.expiresAt < new Date()) {
        // deleteMany: tolerate a concurrent delete (no P2025)
        await this.prisma.idempotencyRecord.deleteMany({
          where: { id: record.id },
        });
        return { isDuplicate: false, inProgress: false };
      }

      if (
        requestHash &&
        record.requestHash &&
        record.requestHash !== requestHash
      ) {
        throw new UnprocessableEntityException(
          'Idempotency key reused with different request payload',
        );
      }

      if (record.status === 'in_progress') {
        return { isDuplicate: true, inProgress: true };
      }

      return {
        isDuplicate: true,
        inProgress: false,
        statusCode: record.statusCode || 200,
        responseBody: record.responseBody,
      };
    }

    return { isDuplicate: false, inProgress: false };
  }

  /**
   * Sets in-progress lock atomically
   */
  async lockKey(
    idempotencyKey: string,
    userId: string,
    requestHash: string,
    projectId?: string,
  ): Promise<void> {
    // Short TTL while in progress so a crashed request cannot block retries for 24h
    const expiresAt = new Date(Date.now() + this.IN_PROGRESS_TTL_SEC * 1000);
    const spaceId = this.getSpaceId(userId, projectId);
    const scopedKey = this.getScopedKey(userId, idempotencyKey);

    // Atomic INSERT on unique (spaceId, idempotencyKey) — prevents TOCTOU double-execution
    const insert = () =>
      this.prisma.idempotencyRecord.create({
        data: {
          spaceId,
          idempotencyKey: scopedKey,
          actorId: userId,
          requestHash,
          status: 'in_progress',
          expiresAt,
        },
      });
    try {
      await insert();
    } catch (err: unknown) {
      if (!(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )) {
        throw err;
      }
      // Reclaim an expired record (stale lock) atomically, then retry once.
      const { count } = await this.prisma.idempotencyRecord.deleteMany({
        where: {
          spaceId,
          idempotencyKey: scopedKey,
          expiresAt: { lt: new Date() },
        },
      });
      if (count === 0) {
        throw new ConflictException(
          'Request with this idempotency key is already in progress',
        );
      }
      try {
        await insert();
      } catch (retryErr: unknown) {
        if (
          retryErr instanceof Prisma.PrismaClientKnownRequestError &&
          retryErr.code === 'P2002'
        ) {
          throw new ConflictException(
            'Request with this idempotency key is already in progress',
          );
        }
        throw retryErr;
      }
    }

    // Save to Redis
    const redisKey = this.getRedisKey(idempotencyKey, userId, projectId);
    if (this.redisCache) {
      try {
        await this.redisCache.set(
          redisKey,
          { status: 'in_progress', requestHash },
          this.IN_PROGRESS_TTL_SEC,
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis idempotency lock error: ${msg}`);
      }
    }
  }

  /**
   * Saves completed execution result atomically
   */
  async saveResult(input: SaveIdempotencyResultInput): Promise<void> {
    const ttl = input.ttlSeconds || this.DEFAULT_TTL_SEC;
    const expiresAt = new Date(Date.now() + ttl * 1000);
    const spaceId = this.getSpaceId(input.userId, input.projectId);
    const scopedKey = this.getScopedKey(input.userId, input.idempotencyKey);

    await this.prisma.idempotencyRecord.upsert({
      where: {
        spaceId_idempotencyKey: {
          spaceId,
          idempotencyKey: scopedKey,
        },
      },
      update: {
        status: 'succeeded',
        statusCode: input.statusCode,
        responseBody:
          (input.responseBody as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        expiresAt,
      },
      create: {
        spaceId,
        idempotencyKey: scopedKey,
        actorId: input.userId,
        requestHash: input.requestHash,
        statusCode: input.statusCode,
        responseBody:
          (input.responseBody as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        status: 'succeeded',
        expiresAt,
      },
    });

    const redisKey = this.getRedisKey(
      input.idempotencyKey,
      input.userId,
      input.projectId,
    );
    if (this.redisCache) {
      try {
        await this.redisCache.set(
          redisKey,
          {
            status: 'succeeded',
            statusCode: input.statusCode,
            responseBody: input.responseBody,
            requestHash: input.requestHash,
          },
          ttl,
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis idempotency save error: ${msg}`);
      }
    }
  }

  /**
   * Clears key on execution failure to allow immediate client retry
   */
  async unlockKey(
    idempotencyKey: string,
    userId: string,
    projectId?: string,
  ): Promise<void> {
    const spaceId = this.getSpaceId(userId, projectId);
    const scopedKey = this.getScopedKey(userId, idempotencyKey);
    try {
      await this.prisma.idempotencyRecord.deleteMany({
        where: {
          spaceId,
          idempotencyKey: scopedKey,
        },
      });
    } catch (err: unknown) {
      // Best effort: the in-progress record also self-expires via its short TTL
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Idempotency unlock DB error: ${msg}`);
    }

    const redisKey = this.getRedisKey(idempotencyKey, userId, projectId);
    if (this.redisCache) {
      try {
        await this.redisCache.del(redisKey);
      } catch (err: unknown) {
        // Redis entry self-expires via TTL
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.debug(`Redis idempotency unlock error: ${msg}`);
      }
    }
  }
}

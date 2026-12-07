import { Injectable, Logger, Optional } from '@nestjs/common';
import { LIBRARY_REDIS_KEYS } from '@/modules/library/core/config/library.config';
import { createHash } from 'crypto';
import { RedisCacheService } from '@/core';
import {
  QueryType,
  ResolvedMetadata,
} from '@/modules/library/ingestion/types/metadata.types';
import { METADATA_POLICY_VERSION } from '@/modules/library/ingestion/domain/metadata.policy';
import { isRecord } from '@/modules/library/core/domain/type-guards.domain';

const NEGATIVE_SENTINEL = '__metadata_negative__';

function isQueryType(val: string | undefined): val is QueryType {
  return (
    val === 'DOI' ||
    val === 'ARXIV' ||
    val === 'PMID' ||
    val === 'ISBN' ||
    val === 'URL' ||
    val === 'TITLE'
  );
}

function isResolvedMetadata(val: unknown): val is ResolvedMetadata {
  return (
    isRecord(val) &&
    typeof val.query === 'string' &&
    typeof val.queryType === 'string' &&
    isQueryType(val.queryType) &&
    typeof val.canonicalId === 'string' &&
    isRecord(val.metadata) &&
    isRecord(val.provenance) &&
    typeof val.resolvedAt === 'string' &&
    typeof val.policyVersion === 'number'
  );
}

interface L1CacheEntry {
  value: ResolvedMetadata | false;
  expiresAt: number;
}

@Injectable()
export class MetadataCache {
  private readonly logger = new Logger(MetadataCache.name);

  // Positive TTLs (seconds)
  private readonly TTL_MAP: Record<QueryType, number> = {
    DOI: 7 * 86_400, // 7 days
    ARXIV: 7 * 86_400, // 7 days
    PMID: 7 * 86_400, // 7 days
    ISBN: 14 * 86_400, // 14 days
    URL: 86_400, // 24 hours
    TITLE: 86_400, // 24 hours
  };

  // Negative TTLs (seconds) — short so new preprints/papers are discovered quickly
  private readonly NEGATIVE_TTL_MAP: Record<QueryType, number> = {
    DOI: 3_600, // 1 hour
    ARXIV: 3_600, // 1 hour
    PMID: 3_600, // 1 hour
    ISBN: 7_200, // 2 hours
    URL: 900, // 15 minutes
    TITLE: 900, // 15 minutes
  };

  // Tier 1: High-Performance In-Memory LRU Cache (<0.05ms latency)
  private readonly l1Cache = new Map<string, L1CacheEntry>();
  private readonly MAX_L1_ENTRIES = 1000;

  constructor(@Optional() private readonly cache?: RedisCacheService) {}

  buildKey(queryType: QueryType, canonicalId: string): string {
    const hash = createHash('md5')
      .update(canonicalId.toLowerCase().trim())
      .digest('hex');
    return LIBRARY_REDIS_KEYS.metadataCache(
      METADATA_POLICY_VERSION,
      queryType,
      hash,
    );
  }

  private resolveQueryTypeFromKey(
    key: string,
    explicitType?: QueryType,
  ): QueryType | undefined {
    if (explicitType && explicitType in this.TTL_MAP) {
      return explicitType;
    }
    const parts = key.split(':');
    const candidate = parts.length >= 3 ? parts[2] : undefined;
    return isQueryType(candidate) ? candidate : undefined;
  }

  /**
   * Retrieves metadata from L1 memory or L2 Redis.
   */
  async get(
    key: string,
    queryType?: QueryType,
  ): Promise<ResolvedMetadata | null | false> {
    const now = Date.now();
    const resolvedQueryType = this.resolveQueryTypeFromKey(key, queryType);

    // 1. Tier 1: Check L1 In-Memory LRU Cache (0ms)
    const l1Entry = this.l1Cache.get(key);
    if (l1Entry) {
      if (l1Entry.expiresAt > now) {
        // Refresh LRU order
        this.l1Cache.delete(key);
        this.l1Cache.set(key, l1Entry);

        if (l1Entry.value === false) {
          this.logger.debug(`L1 Negative Cache HIT: ${key}`);
          return false;
        }
        this.logger.debug(`L1 Cache HIT (0ms): ${key}`);
        return l1Entry.value;
      } else {
        // Expired entry
        this.l1Cache.delete(key);
      }
    }

    // 2. Tier 2: Check L2 Redis Cache
    if (!this.cache || !this.cache.isReady()) {
      return null;
    }

    try {
      const raw = await this.cache.get<string | ResolvedMetadata>(key);
      if (raw === null || raw === undefined) return null;

      if (raw === NEGATIVE_SENTINEL) {
        this.logger.debug(`L2 Redis Negative Cache HIT: ${key}`);
        const negativeTtl = resolvedQueryType
          ? (this.NEGATIVE_TTL_MAP[resolvedQueryType] ?? 900)
          : 900;
        this.setL1(key, false, negativeTtl);
        return false;
      }

      this.logger.debug(`L2 Redis Cache HIT: ${key}`);
      let parsed: ResolvedMetadata;
      if (typeof raw === 'string') {
        const decoded: unknown = JSON.parse(raw);
        if (!isResolvedMetadata(decoded)) {
          return null;
        }
        parsed = decoded;
      } else {
        parsed = raw;
      }

      const positiveTtl = resolvedQueryType
        ? (this.TTL_MAP[resolvedQueryType] ?? 3_600)
        : 3_600;
      this.setL1(key, parsed, positiveTtl);
      return parsed;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Cache GET failed for key "${key}": ${msg}`);
      return null;
    }
  }

  /**
   * Sets positive resolved metadata in both L1 In-Memory and L2 Redis.
   */
  async set(
    key: string,
    value: ResolvedMetadata,
    queryType: QueryType,
  ): Promise<void> {
    const ttl = this.TTL_MAP[queryType] ?? 86_400;

    // 1. Set L1 In-Memory
    this.setL1(key, value, ttl);

    // 2. Set L2 Redis
    if (!this.cache || !this.cache.isReady()) return;

    try {
      await this.cache.set(key, value, ttl);
      this.logger.debug(`L2 Redis SET (TTL=${ttl}s): ${key}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`L2 Cache SET failed for key "${key}": ${msg}`);
    }
  }

  /**
   * Sets negative sentinel in both L1 In-Memory and L2 Redis.
   */
  async setNegative(key: string, queryType: QueryType): Promise<void> {
    const ttl = this.NEGATIVE_TTL_MAP[queryType] ?? 900;

    // 1. Set L1 In-Memory negative
    this.setL1(key, false, ttl);

    // 2. Set L2 Redis negative
    if (!this.cache || !this.cache.isReady()) return;

    try {
      await this.cache.set(key, NEGATIVE_SENTINEL, ttl);
      this.logger.debug(`L2 Redis Negative SET (TTL=${ttl}s): ${key}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`L2 Negative SET failed for key "${key}": ${msg}`);
    }
  }

  /**
   * Internal helper to insert/update entry in L1 LRU Cache.
   */
  private setL1(
    key: string,
    value: ResolvedMetadata | false,
    ttlSeconds: number,
  ): void {
    const now = Date.now();
    if (this.l1Cache.has(key)) {
      this.l1Cache.delete(key);
    } else if (this.l1Cache.size >= this.MAX_L1_ENTRIES) {
      for (const [k, entry] of this.l1Cache.entries()) {
        if (entry.expiresAt <= now) {
          this.l1Cache.delete(k);
        }
      }
      if (this.l1Cache.size >= this.MAX_L1_ENTRIES) {
        const oldestKey = this.l1Cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.l1Cache.delete(oldestKey);
        }
      }
    }

    const expiresAt = now + ttlSeconds * 1000;
    this.l1Cache.set(key, { value, expiresAt });
  }

  /**
   * Clears L1 in-memory cache (primarily for unit tests).
   */
  clearMemoryCache(): void {
    this.l1Cache.clear();
  }

  get available(): boolean {
    return true;
  }

  get redisAvailable(): boolean {
    return Boolean(this.cache && this.cache.isReady());
  }
}

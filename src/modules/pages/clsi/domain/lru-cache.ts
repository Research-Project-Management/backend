/**
 * modules/pages/clsi/domain/lru-cache.ts
 * O(1) bounded Least-Recently-Used (LRU) cache backed by Map insertion order,
 * supporting both entry-count and optional total-byte-budget eviction.
 */

export interface BoundedLruCacheOptions<V> {
  readonly maxBytes?: number;
  readonly sizeCalculation?: (value: V) => number;
}

export class BoundedLruCache<K, V> {
  private readonly store = new Map<K, { value: V; bytes: number }>();
  private readonly maxBytes?: number;
  private readonly sizeCalculation?: (value: V) => number;
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number,
    options?: BoundedLruCacheOptions<V>,
  ) {
    if (maxEntries < 1) {
      throw new RangeError('BoundedLruCache maxEntries must be >= 1');
    }
    if (options?.maxBytes !== undefined && options.maxBytes < 1) {
      throw new RangeError('BoundedLruCache maxBytes must be >= 1');
    }
    this.maxBytes = options?.maxBytes;
    this.sizeCalculation = options?.sizeCalculation;
  }

  public get size(): number {
    return this.store.size;
  }

  public get currentBytes(): number {
    return this.totalBytes;
  }

  public get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) return undefined;
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  public set(key: K, value: V): void {
    const existing = this.store.get(key);
    if (existing !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
      this.store.delete(key);
    }

    const entryBytes = this.sizeCalculation
      ? Math.max(0, this.sizeCalculation(value))
      : 0;

    if (this.maxBytes !== undefined && entryBytes > this.maxBytes) {
      return;
    }

    while (
      this.store.size > 0 &&
      (this.store.size >= this.maxEntries ||
        (this.maxBytes !== undefined &&
          this.totalBytes + entryBytes > this.maxBytes))
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.store.get(oldestKey);
      if (evicted !== undefined) {
        this.totalBytes = Math.max(0, this.totalBytes - evicted.bytes);
      }
      this.store.delete(oldestKey);
    }

    this.store.set(key, { value, bytes: entryBytes });
    this.totalBytes += entryBytes;
  }

  public delete(key: K): boolean {
    const existing = this.store.get(key);
    if (existing !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
    }
    return this.store.delete(key);
  }

  public clear(): void {
    this.store.clear();
    this.totalBytes = 0;
  }
}

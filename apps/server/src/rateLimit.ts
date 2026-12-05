export interface RateLimitOptions {
  readonly capacity?: number;
  readonly refillPerSecond?: number;
  readonly now?: () => number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const DEFAULT_CAPACITY = 30;
const DEFAULT_REFILL_PER_SECOND = 10;

/** Per-key token bucket used for per-principal and per-connection WS limits. */
export class TokenBucketRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly now: () => number;

  constructor(options: RateLimitOptions = {}) {
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
    this.refillPerSecond = options.refillPerSecond ?? DEFAULT_REFILL_PER_SECOND;
    this.now = options.now ?? (() => Date.now());
    if (!Number.isFinite(this.capacity) || this.capacity <= 0) {
      throw new RangeError('Rate limit capacity must be a positive number');
    }
    if (!Number.isFinite(this.refillPerSecond) || this.refillPerSecond < 0) {
      throw new RangeError('Rate limit refillPerSecond must be a non-negative number');
    }
  }

  take(key: string, cost = 1): boolean {
    if (!Number.isFinite(cost) || cost <= 0) {
      throw new RangeError('Rate limit cost must be a positive number');
    }
    const bucket = this.bucketFor(key);
    if (bucket.tokens < cost) return false;
    bucket.tokens -= cost;
    return true;
  }

  retryAfterMs(key: string, cost = 1): number {
    const bucket = this.bucketFor(key);
    if (bucket.tokens >= cost) return 0;
    if (this.refillPerSecond === 0) return Number.POSITIVE_INFINITY;
    return Math.ceil(((cost - bucket.tokens) / this.refillPerSecond) * 1_000);
  }

  reset(key?: string): void {
    if (key === undefined) this.buckets.clear();
    else this.buckets.delete(key);
  }

  get size(): number {
    return this.buckets.size;
  }

  private bucketFor(key: string): Bucket {
    const now = this.now();
    const existing = this.buckets.get(key);
    if (!existing) {
      const created: Bucket = { tokens: this.capacity, updatedAt: now };
      this.buckets.set(key, created);
      return created;
    }
    const elapsedSeconds = Math.max(0, now - existing.updatedAt) / 1_000;
    existing.tokens = Math.min(
      this.capacity,
      existing.tokens + elapsedSeconds * this.refillPerSecond,
    );
    existing.updatedAt = now;
    return existing;
  }
}

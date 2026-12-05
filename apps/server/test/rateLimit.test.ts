import { describe, expect, it } from 'vitest';
import { TokenBucketRateLimiter } from '../src';

describe('TokenBucketRateLimiter', () => {
  it('consumes burst capacity and refills over time', () => {
    let clock = 0;
    const limiter = new TokenBucketRateLimiter({
      now: () => clock,
      capacity: 2,
      refillPerSecond: 1,
    });

    expect(limiter.take('p1')).toBe(true);
    expect(limiter.take('p1')).toBe(true);
    expect(limiter.take('p1')).toBe(false);
    expect(limiter.retryAfterMs('p1')).toBe(1_000);

    clock = 500;
    expect(limiter.take('p1')).toBe(false);
    clock = 1_000;
    expect(limiter.take('p1')).toBe(true);
  });

  it('keeps buckets isolated per key and reports infinite wait without refill', () => {
    const limiter = new TokenBucketRateLimiter({
      capacity: 1,
      refillPerSecond: 0,
      now: () => 0,
    });

    expect(limiter.take('p1')).toBe(true);
    expect(limiter.take('p1')).toBe(false);
    expect(limiter.take('p2')).toBe(true);
    expect(limiter.retryAfterMs('p1')).toBe(Number.POSITIVE_INFINITY);
    expect(limiter.size).toBe(2);

    limiter.reset('p1');
    expect(limiter.take('p1')).toBe(true);
  });

  it('validates configuration and cost', () => {
    expect(() => new TokenBucketRateLimiter({ capacity: 0 })).toThrow(RangeError);
    expect(() => new TokenBucketRateLimiter({ refillPerSecond: -1 })).toThrow(RangeError);
    const limiter = new TokenBucketRateLimiter();
    expect(() => limiter.take('p1', 0)).toThrow(RangeError);
  });
});

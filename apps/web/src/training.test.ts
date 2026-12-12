import { describe, expect, it } from 'vitest';
import { SEATS, assertDeckComplete, encodeCard } from '@card-platform/pig-domain';
import {
  buildTrainingDealContext,
  deriveTrainingDealSeed,
  trainingBucketForIndex,
  trainingScoresForBucket,
} from './training';

describe('single-deal training sampler', () => {
  it('uses a deterministic 5/4/1 context mix', () => {
    expect(trainingBucketForIndex(0)).toBe('REGULAR');
    expect(trainingBucketForIndex(4)).toBe('REGULAR');
    expect(trainingBucketForIndex(5)).toBe('THRESHOLD');
    expect(trainingBucketForIndex(8)).toBe('THRESHOLD');
    expect(trainingBucketForIndex(9)).toBe('DEAL_LIMIT');
    expect(trainingBucketForIndex(19)).toBe('DEAL_LIMIT');
  });

  it('derives a stable 32-byte seed from the visible suite label and index', async () => {
    const first = await deriveTrainingDealSeed('demo', 7);
    const second = await deriveTrainingDealSeed('demo', 7);
    const other = await deriveTrainingDealSeed('demo', 8);

    expect(first).toMatch(/^[\da-f]{64}$/);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
  });

  it('keeps injected scores inside the legal pre-deal range', () => {
    for (const bucket of ['REGULAR', 'THRESHOLD', 'DEAL_LIMIT'] as const) {
      for (let index = 0; index < 50; index += 1) {
        const scores = trainingScoresForBucket(bucket, index);
        expect(scores.A).toBeGreaterThan(-1000);
        expect(scores.A).toBeLessThan(1000);
        expect(scores.B).toBeGreaterThan(-1000);
        expect(scores.B).toBeLessThan(1000);
      }
    }
  });

  it('builds a complete deal with 52 unique cards and a legal leader', async () => {
    const context = await buildTrainingDealContext({ suiteSeed: 'demo', index: 0 });
    const cards = SEATS.flatMap((seat) => context.hands[seat]);
    assertDeckComplete(cards);
    expect(cards).toHaveLength(52);
    for (const seat of SEATS) expect(context.hands[seat]).toHaveLength(13);
    expect(context.dealNumber).toBe(1);
    expect(context.leaderSource).toBe('SPADE_3');
    expect(context.hands[context.leaderSeat]).toContain(encodeCard('♠', 3));
  });

  it('reproduces the same hands for the same suite and index', async () => {
    const first = await buildTrainingDealContext({ suiteSeed: 'repeat', index: 11 });
    const second = await buildTrainingDealContext({ suiteSeed: 'repeat', index: 11 });
    expect(second.hands).toEqual(first.hands);
    expect(second.seed).toBe(first.seed);
    expect(second.scoresBefore).toEqual(first.scoresBefore);
  });
});

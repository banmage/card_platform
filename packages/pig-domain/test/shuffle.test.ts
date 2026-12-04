import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '../src/cards';
import {
  createXoshiro256StarStarV1,
  dealHands,
  findSpade3Owner,
  shuffleWithDealSeed,
  uniformInclusive,
} from '../src/shuffle';

const KNOWN_STATE_SEED =
  '0100000000000000020000000000000003000000000000000400000000000000';
const SEQUENTIAL_SEED =
  '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

describe('xoshiro256** and unbiased integer sampling', () => {
  it('matches the xoshiro256** reference stream for state [1, 2, 3, 4]', async () => {
    const prng = await createXoshiro256StarStarV1(KNOWN_STATE_SEED);
    expect(prng.nextUint64()).toBe(0x2d00n);
    expect(prng.nextUint64()).toBe(0n);
    expect(prng.nextUint64()).toBe(0x5a007080n);
    expect(prng.nextUint64()).toBe(0x10e0000000009d80n);
  });

  it('uses rejection sampling rather than modulo reduction', () => {
    const samples = [7n, 5n];
    let calls = 0;
    const result = uniformInclusive(
      {
        nextUint64: () => {
          const sample = samples[calls];
          calls += 1;
          if (sample === undefined) throw new Error('Unexpected extra PRNG sample');
          return sample;
        },
      },
      0,
      5,
    );
    expect(result).toBe(5);
    expect(calls).toBe(2);
  });

  it('rejects invalid bounds', () => {
    const prng = { nextUint64: () => 0n };
    expect(() => uniformInclusive(prng, 1, 0)).toThrow(RangeError);
    expect(() => uniformInclusive(prng, 0.5, 2)).toThrow(RangeError);
    expect(
      uniformInclusive(prng, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    ).toBe(-Number.MAX_SAFE_INTEGER);
  });

  it('does not consume randomness for a single-value range', () => {
    let calls = 0;
    expect(uniformInclusive({ nextUint64: () => { calls += 1; return 0n; } }, 4, 4)).toBe(4);
    expect(calls).toBe(0);
  });
});

describe('deterministic shuffle and dealing', () => {
  it('matches the versioned shuffle vector for a fixed 32-byte seed', async () => {
    const deck = await shuffleWithDealSeed(SEQUENTIAL_SEED);
    expect(deck.slice(0, 12)).toEqual([1, 23, 18, 12, 20, 15, 14, 11, 3, 36, 46, 40]);
    expect([...deck].sort((a, b) => a - b)).toEqual(ALL_CARDS);
    expect(await shuffleWithDealSeed(SEQUENTIAL_SEED)).toEqual(deck);
  });

  it('re-seeds the all-zero xoshiro state with HMAC-SHA256', async () => {
    const deck = await shuffleWithDealSeed('0'.repeat(64));
    expect(deck.slice(0, 12)).toEqual([34, 48, 17, 3, 4, 5, 8, 32, 21, 28, 25, 40]);
  });

  it('deals one card per seat per round and locates the spade three holder', async () => {
    const deck = await shuffleWithDealSeed(SEQUENTIAL_SEED);
    const hands = dealHands(deck);
    expect(Object.values(hands).map((hand) => hand.length)).toEqual([13, 13, 13, 13]);
    expect(findSpade3Owner(hands)).toBe('S');
    expect(Object.values(hands).flat().sort((a, b) => a - b)).toEqual(ALL_CARDS);
  });

  it('rejects invalid seeds and incomplete or duplicate decks', async () => {
    await expect(shuffleWithDealSeed('abc')).rejects.toThrow('64 hex chars');
    expect(() => dealHands(ALL_CARDS.slice(1))).toThrow('Deck size');
    expect(() => dealHands([...ALL_CARDS.slice(1), ALL_CARDS[1]])).toThrow('duplicate');
  });
});

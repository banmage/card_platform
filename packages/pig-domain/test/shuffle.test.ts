import { describe, expect, it } from 'vitest';
import { ALL_CARDS, cardSuit, type Seat } from '../src/cards';
import {
  createRawXoshiro256StarStarV1,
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

/** P(a 13-card hand is void in one specific suit) = C(39,13) / C(52,13). */
function voidProbabilityForOneSuit(): number {
  let probability = 1;
  for (let draw = 0; draw < 13; draw += 1) {
    probability *= (39 - draw) / (52 - draw);
  }
  return probability;
}

describe('xoshiro256** and unbiased integer sampling', () => {
  it('matches the xoshiro256** reference stream for raw state [1, 2, 3, 4]', async () => {
    const prng = await createRawXoshiro256StarStarV1(KNOWN_STATE_SEED);
    expect(prng.nextUint64()).toBe(0x2d00n);
    expect(prng.nextUint64()).toBe(0n);
    expect(prng.nextUint64()).toBe(0x5a007080n);
    expect(prng.nextUint64()).toBe(0x10e0000000009d80n);
  });

  it('expands sparse seeds before initializing the deal generator', async () => {
    const sparseSeed = '0'.repeat(63) + '1';
    const raw = await createRawXoshiro256StarStarV1(sparseSeed);
    const expanded = await createXoshiro256StarStarV1(sparseSeed);

    // State [1, 0, 0, 0] starts with a zero output; the expanded seed must not.
    expect(raw.nextUint64()).toBe(0n);
    expect(expanded.nextUint64()).not.toBe(0n);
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
    expect(deck.slice(0, 12)).toEqual([47, 50, 34, 6, 17, 13, 32, 42, 39, 28, 3, 8]);
    expect([...deck].sort((a, b) => a - b)).toEqual(ALL_CARDS);
    expect(await shuffleWithDealSeed(SEQUENTIAL_SEED)).toEqual(deck);
  });

  it('expands the all-zero seed into a usable deterministic state', async () => {
    const deck = await shuffleWithDealSeed('0'.repeat(64));
    expect(deck.slice(0, 12)).toEqual([44, 31, 12, 13, 14, 48, 46, 17, 8, 50, 38, 34]);
  });

  it('keeps sequential sparse seeds from biasing suit voids', async () => {
    const deals = 1_000;
    const seats: readonly Seat[] = ['S', 'E', 'N', 'W'];
    const voidBySuit: Record<string, number> = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };

    for (let index = 0; index < deals; index += 1) {
      const seed = (index + 1).toString(16).padStart(64, '0');
      const hands = dealHands(await shuffleWithDealSeed(seed));
      for (const seat of seats) {
        for (const suit of ['♠', '♥', '♦', '♣'] as const) {
          if (!hands[seat].some((card) => cardSuit(card) === suit)) voidBySuit[suit] += 1;
        }
      }
    }

    const hands = deals * seats.length;
    const expected = hands * voidProbabilityForOneSuit();
    for (const suit of ['♠', '♥', '♦', '♣'] as const) {
      // A raw sparse state produced roughly 40% fewer club voids than expected;
      // ±35% keeps this deterministic regression test strict enough to catch it.
      expect(voidBySuit[suit]).toBeGreaterThan(expected * 0.65);
      expect(voidBySuit[suit]).toBeLessThan(expected * 1.35);
    }
  });

  it('deals one card per seat per round and locates the spade three holder', async () => {
    const deck = await shuffleWithDealSeed(SEQUENTIAL_SEED);
    const hands = dealHands(deck);
    expect(Object.values(hands).map((hand) => hand.length)).toEqual([13, 13, 13, 13]);
    expect(findSpade3Owner(hands)).toBe('W');
    expect(Object.values(hands).flat().sort((a, b) => a - b)).toEqual(ALL_CARDS);
  });

  it('rejects invalid seeds and incomplete or duplicate decks', async () => {
    await expect(shuffleWithDealSeed('abc')).rejects.toThrow('64 hex chars');
    expect(() => dealHands(ALL_CARDS.slice(1))).toThrow('Deck size');
    expect(() => dealHands([...ALL_CARDS.slice(1), ALL_CARDS[1]])).toThrow('duplicate');
  });
});

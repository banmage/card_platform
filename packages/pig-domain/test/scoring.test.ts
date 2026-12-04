import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  encodeCard,
  type CardCode,
  type Seat,
} from '../src/cards';
import type { RevealedLight } from '../src/lighting';
import { calculateDealScore, settleMatch, settleRoundAfterDeal } from '../src/scoring';

function distribute(selected: readonly CardCode[]): Record<Seat, CardCode[]> {
  const cards = new Set(selected);
  const result: Record<Seat, CardCode[]> = { S: [...selected], E: [], N: [], W: [] };
  let nextSeat = 0;
  for (const card of ALL_CARDS) {
    if (cards.has(card)) continue;
    const target = SEATS[1 + (nextSeat % 3)];
    result[target].push(card);
    nextSeat += 1;
  }
  return result;
}

function originalHandsWithSpadeCount(count: number): Record<Seat, CardCode[]> {
  const south = [PIG, ...ALL_CARDS.filter((card) => cardSuit(card) === '♠' && card !== PIG).slice(0, count - 1)];
  for (const card of ALL_CARDS) {
    if (south.length === 13) break;
    if (!south.includes(card) && cardSuit(card) !== '♠') south.push(card);
  }
  const otherHands = distribute(south);
  return otherHands;
}

function lights(cards: readonly CardCode[]): RevealedLight[] {
  return cards.map((card, index) => ({
    card,
    seat: SEATS[index],
    isAuto: false,
  }));
}

const VALID_ORIGINAL_HANDS = distribute(ALL_CARDS.slice(0, 13));

describe('deal scoring', () => {
  it('applies the single-spade lit-pig exception and ordinary pig penalty', () => {
    const captured = distribute([PIG]);
    const score = calculateDealScore(captured, originalHandsWithSpadeCount(1), lights([PIG]));

    expect(score.players.S).toMatchObject({
      baseScore: -100,
      lightingAdjustment: -100,
      pigAdjustment: 0,
      finalScore: -200,
    });
  });

  it('applies the additional窝猪 penalty when the lit-pig owner has multiple spades', () => {
    const captured = distribute([PIG]);
    const score = calculateDealScore(captured, originalHandsWithSpadeCount(2), lights([PIG]));

    expect(score.players.S.finalScore).toBe(-400);
    expect(score.players.S.pigAdjustment).toBe(-200);
  });

  it('reverses all captured hearts and doubles the reversal when red is lit', () => {
    const hearts = ALL_CARDS.filter((card) => cardSuit(card) === '♥');
    const captured = distribute(hearts);

    expect(calculateDealScore(captured, VALID_ORIGINAL_HANDS, []).players.S.finalScore).toBe(200);
    expect(calculateDealScore(captured, VALID_ORIGINAL_HANDS, lights([HEART_A])).players.S.finalScore).toBe(400);
  });

  it('treats a zero-value heart as a scoring card for transformer solo status', () => {
    const captured = distribute([TRANSFORMER, encodeCard('♥', 4)]);
    const score = calculateDealScore(captured, VALID_ORIGINAL_HANDS, []);

    expect(score.players.S).toMatchObject({
      isSoloTransformer: false,
      transformerMultiplier: 2,
      transformerAdjustment: 0,
      finalScore: 0,
    });
  });

  it('awards the solo transformer bonus when it is the only scoring card', () => {
    const captured = distribute([TRANSFORMER, encodeCard('♣', 2)]);
    const score = calculateDealScore(captured, VALID_ORIGINAL_HANDS, lights([TRANSFORMER]));

    expect(score.players.S).toMatchObject({
      isSoloTransformer: true,
      transformerAdjustment: 100,
      finalScore: 100,
    });
  });

  it('prioritizes slam over ordinary scoring and counts all-lit key cards', () => {
    const slamCards = [
      PIG,
      SHEEP,
      TRANSFORMER,
      ...ALL_CARDS.filter((card) => cardSuit(card) === '♥'),
    ];
    const score = calculateDealScore(
      distribute(slamCards),
      VALID_ORIGINAL_HANDS,
      lights([PIG, SHEEP, TRANSFORMER, HEART_A]),
    );

    expect(score).toMatchObject({
      isSlam: true,
      slamSeat: 'S',
      slamAllLit: true,
      teams: { A: 0, B: 0 },
    });
  });
});

describe('round and match settlements', () => {
  it('prioritizes thresholds over deal-limit fallback and resolves dual thresholds', () => {
    expect(settleRoundAfterDeal({ A: -1000, B: 1000 }, null, false, 20, 20)).toMatchObject({
      pigHeads: { A: 3, B: 0 },
      winner: 'B',
      reason: 'THRESHOLD',
    });
    expect(settleRoundAfterDeal({ A: 1200, B: 1000 }, null, false, 20, 20)).toMatchObject({
      pigHeads: { A: 2, B: 2 },
      winner: 'A',
      reason: 'THRESHOLD',
    });
  });

  it('uses the last-round score as the final match tiebreaker', () => {
    expect(settleMatch(
      { A: 3, B: 3 },
      { A: 1, B: 1 },
      { A: -100, B: 50 },
    )).toEqual({ winner: 'B', loser: 'A', basis: 'LAST_ROUND_SMALL_SCORE' });
  });
});

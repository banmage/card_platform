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
import {
  calculateDealScore,
  settleMatch,
  settleRoundAfterDeal,
  slamRoundScores,
  teamStatuses,
} from '../src/scoring';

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

function distributeAssignments(
  assignments: Partial<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  const result: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  const assigned = new Set<CardCode>();
  for (const seat of SEATS) {
    for (const card of assignments[seat] ?? []) {
      result[seat].push(card);
      assigned.add(card);
    }
  }
  let index = 0;
  for (const card of ALL_CARDS) {
    if (assigned.has(card)) continue;
    result[SEATS[index % SEATS.length]].push(card);
    index += 1;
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

function originalHandsWithSeatSpadeCount(seat: Seat, count: number): Record<Seat, CardCode[]> {
  const hand = [
    PIG,
    ...ALL_CARDS.filter((card) => cardSuit(card) === '♠' && card !== PIG).slice(0, count - 1),
  ];
  for (const card of ALL_CARDS) {
    if (hand.length === 13) break;
    if (!hand.includes(card) && cardSuit(card) !== '♠') hand.push(card);
  }
  const result: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  result[seat] = hand;
  const others = SEATS.filter((candidate) => candidate !== seat);
  let index = 0;
  for (const card of ALL_CARDS) {
    if (hand.includes(card)) continue;
    result[others[index % others.length]].push(card);
    index += 1;
  }
  return result;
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

  it('stacks 窝猪 and 高变 for the pig lighter, then sums the team score', () => {
    const hearts = ALL_CARDS.filter((card) => cardSuit(card) === '♥');
    const captured = distributeAssignments({
      E: [PIG, TRANSFORMER],
      W: [SHEEP, ...hearts],
    });
    const score = calculateDealScore(
      captured,
      originalHandsWithSeatSpadeCount('E', 2),
      [
        { card: PIG, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'E', isAuto: false },
        { card: HEART_A, seat: 'W', isAuto: false },
      ],
    );

    expect(score.players.E).toMatchObject({
      baseScore: -100,
      lightingAdjustment: -100,
      pigAdjustment: -200,
      transformerMultiplier: 4,
      transformerAdjustment: -1200,
      finalScore: -1600,
    });
    // 西家收齐红桃且亮红：红桃反转为 +400，羊 +100，合计 +500。
    expect(score.players.W.finalScore).toBe(500);
    // 东家个人 -1600，但 B 队小分是东 + 西，所以显示为 -1100。
    expect(score.teams.B).toBe(-1100);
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

  it('draws one head per full -1000 and two per full +1000', () => {
    expect(settleRoundAfterDeal({ A: -1999, B: 0 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 1, B: 0 },
    });
    expect(settleRoundAfterDeal({ A: -2000, B: 0 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 2, B: 0 },
    });
    expect(settleRoundAfterDeal({ A: -3000, B: 0 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 3, B: 0 },
    });
    expect(settleRoundAfterDeal({ A: 0, B: 2000 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 4, B: 0 },
    });
    // A=-2000 makes A draw 2, and B=+2000 makes the opponent (A) draw 4 more.
    expect(settleRoundAfterDeal({ A: -2000, B: 2000 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 6, B: 0 },
    });
    expect(settleRoundAfterDeal({ A: 2000, B: -2000 }, null, false, 1, 20)).toMatchObject({
      pigHeads: { A: 0, B: 6 },
    });
  });

  it('uses wins first, then total heads and last-round tiebreakers', () => {
    expect(settleMatch(
      { A: 3, B: 2 },
      { A: 9, B: 1 },
      { A: 1, B: 0 },
      { A: -100, B: 50 },
    )).toMatchObject({ winner: 'A', basis: 'WINS' });
    expect(settleMatch(
      { A: 2, B: 2 },
      { A: 1, B: 3 },
      { A: 1, B: 0 },
      { A: -100, B: 50 },
    )).toMatchObject({ winner: 'A', basis: 'TOTAL_PIG_HEADS' });
    expect(settleMatch(
      { A: 2, B: 2 },
      { A: 3, B: 3 },
      { A: 1, B: 1 },
      { A: -100, B: 50 },
    )).toEqual({
      winner: 'B',
      loser: 'A',
      basis: 'LAST_ROUND_SMALL_SCORE',
      wins: { A: 2, B: 2 },
      totalPigHeads: { A: 3, B: 3 },
      lastRoundPigHeads: { A: 1, B: 1 },
      lastRoundScores: { A: -100, B: 50 },
    });
  });

  it('settles a tied 20-deal round as a draw with one head each', () => {
    const draw = settleRoundAfterDeal({ A: 0, B: 0 }, null, false, 20, 20);
    expect(draw).toMatchObject({ result: 'DRAW', pigHeads: { A: 1, B: 1 } });
  });

  it('sets slam small scores and derives heads and statuses through the threshold', () => {
    expect(slamRoundScores('S', false)).toEqual({ A: 990, B: -1200 });
    expect(slamRoundScores('S', true)).toEqual({ A: 1600, B: -990 });

    expect(settleRoundAfterDeal({ A: 0, B: 0 }, 'S', false, 1, 20)).toMatchObject({
      pigHeads: { A: 0, B: 1 },
      winner: 'A',
      reason: 'SLAM',
      status: { A: null, B: 'BANKRUPT' },
    });
    expect(settleRoundAfterDeal({ A: 0, B: 0 }, 'S', true, 1, 20)).toMatchObject({
      pigHeads: { A: 0, B: 2 },
      winner: 'A',
      reason: 'SLAM',
      status: { A: 'IMMORTAL', B: null },
    });
    expect(settleRoundAfterDeal({ A: 0, B: 0 }, 'E', false, 1, 20)).toMatchObject({
      pigHeads: { A: 1, B: 0 },
      winner: 'B',
      reason: 'SLAM',
    });
  });

  it('derives 成仙/破产 display statuses from the round small score', () => {
    expect(teamStatuses({ A: 1000, B: -1000 })).toEqual({
      A: 'IMMORTAL',
      B: 'BANKRUPT',
    });
    expect(teamStatuses({ A: 999, B: -999 })).toEqual({ A: null, B: null });
  });
});
